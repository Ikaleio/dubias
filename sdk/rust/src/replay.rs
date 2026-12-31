//! Replay comparisons use the same scored numbers as the ranker. Only the unused tail is free.
use crate::{Diagnostic, data::Model};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReferenceMatch {
    pub sample: usize,
    pub model: String,
    pub reply_length: usize,
    pub reference_length: usize,
    pub edits: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SamplePair {
    pub a: usize,
    pub b: usize,
    pub length: usize,
    pub edits: usize,
}

/// Sample numbers start at 1. Zero edits means an exact match through the shorter sequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Replay {
    pub references: Vec<ReferenceMatch>,
    pub pairs: Vec<SamplePair>,
}

impl Replay {
    pub(crate) fn exact(&self) -> bool {
        self.references.iter().any(|m| m.edits == 0) || self.pairs.iter().any(|p| p.edits == 0)
    }
}

fn distance(a: &[u32], b: &[u32]) -> Option<usize> {
    let n = a.len().min(b.len());
    if n < 80 {
        return None;
    }
    let k = n / 50;
    let p = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    if p == n {
        return Some(0);
    }
    let x = a.len().min(n + k) - p;
    let y = b.len().min(n + k) - p;
    let inf = k + 1;
    let mut tail = inf;
    let mut prev: Vec<usize> = (0..=y).collect();
    let mut curr = vec![0; y + 1];
    for i in 1..=x {
        let lo = i.saturating_sub(k).max(1);
        let hi = y.min(i + k);
        curr[lo - 1] = i.min(inf);
        if i + k <= y {
            prev[hi] = inf;
        }
        let mut best = inf;
        for j in lo..=hi {
            let sub = prev[j - 1] + usize::from(a[p + i - 1] != b[p + j - 1]);
            curr[j] = sub.min(curr[j - 1] + 1).min(prev[j] + 1);
            best = best.min(curr[j]);
        }
        if hi == y {
            tail = tail.min(curr[y]);
        }
        if i == x {
            tail = tail.min(best);
        }
        if best > k {
            break;
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    (tail <= k).then_some(tail)
}

struct Row {
    model: usize,
    data: usize,
    start: usize,
    len: usize,
}

#[derive(Default)]
pub(crate) struct ReplayIndex {
    extra: Vec<Vec<u32>>,
    rows: Vec<Row>,
    blocks: HashMap<[u32; 8], Vec<usize>>,
    longest: usize,
}

impl ReplayIndex {
    pub fn new(packed: &[Vec<u32>], extra: Vec<Vec<u32>>, models: usize) -> Option<Self> {
        let mut index = Self::default();
        for (model, words) in packed.iter().enumerate() {
            let mut pos = 1;
            while pos < words.len() {
                let len = words[pos] as usize;
                pos += 1;
                let seq = words.get(pos..pos.checked_add(len)?)?;
                index.add(model, model, pos, seq)?;
                pos += len;
            }
        }
        for (i, row) in extra.iter().enumerate() {
            let model = *row.first()? as usize;
            if model >= models {
                return None;
            }
            index.add(model, packed.len() + i, 1, &row[1..])?;
        }
        index.extra = extra;
        Some(index)
    }

    fn add(&mut self, model: usize, data: usize, start: usize, seq: &[u32]) -> Option<()> {
        if seq.len() < 80 {
            return None;
        }
        let id = self.rows.len();
        self.rows.push(Row {
            model,
            data,
            start,
            len: seq.len(),
        });
        self.longest = self.longest.max(seq.len());
        // At least one of k+1 disjoint blocks survives k edits.
        for block in seq.chunks_exact(8).take(seq.len() / 50 + 1) {
            self.blocks.entry(block.try_into().ok()?).or_default().push(id);
        }
        Some(())
    }

    fn lookup(&self, seq: &[u32], sample: usize, packed: &[Vec<u32>], models: &[Model]) -> Option<ReferenceMatch> {
        if seq.len() < 80 {
            return None;
        }
        let mut seen = HashSet::new();
        let mut winner = None;
        let k = seq.len().min(self.longest) / 50;
        for block in seq.windows(8).take(9 * k + 1) {
            let Some(ids) = self.blocks.get(block) else { continue };
            for &id in ids {
                if !seen.insert(id) {
                    continue;
                }
                let row = &self.rows[id];
                let words = packed
                    .get(row.data)
                    .unwrap_or_else(|| &self.extra[row.data - packed.len()]);
                if let Some(edits) = distance(seq, &words[row.start..row.start + row.len]) {
                    if winner.is_none_or(|best| (edits, id) < best) {
                        winner = Some((edits, id))
                    }
                }
            }
        }
        let (edits, id) = winner?;
        let row = &self.rows[id];
        Some(ReferenceMatch {
            sample,
            model: models[row.model].id.clone(),
            reply_length: seq.len(),
            reference_length: row.len,
            edits,
        })
    }

    pub fn check(
        &self,
        samples: &[Vec<u32>],
        diagnostics: &[Diagnostic],
        packed: &[Vec<u32>],
        models: &[Model],
    ) -> Option<Replay> {
        let mut references = Vec::new();
        let mut pairs = Vec::new();
        for (i, a) in samples.iter().enumerate() {
            if !diagnostics[i].accepted {
                continue;
            }
            if let Some(m) = self.lookup(a, i + 1, packed, models) {
                references.push(m)
            }
            for (j, b) in samples.iter().enumerate().skip(i + 1) {
                if diagnostics[j].accepted {
                    if let Some(edits) = distance(a, b) {
                        pairs.push(SamplePair {
                            a: i + 1,
                            b: j + 1,
                            length: a.len().min(b.len()),
                            edits,
                        });
                    }
                }
            }
        }
        (!references.is_empty() || !pairs.is_empty()).then_some(Replay { references, pairs })
    }
}
