import type { SharedDetector } from './shared-detector'

// Sample numbers in warnings start at 1, including gaps for rejected replies.
export interface ReferenceMatch {
  sample: number
  model: string
  reply_length: number
  reference_length: number
  edits: number
}
export interface SamplePair { a: number; b: number; length: number; edits: number }
export interface Replay { references: ReferenceMatch[]; pairs: SamplePair[] }

export function exactReplay(replay?: Replay | null) {
  return !!replay && (replay.references.some(m => !m.edits) || replay.pairs.some(m => !m.edits))
}

const minLength = 80
const block = 8
const buckets = 16384
const budget = (n: number) => Math.floor(n / 50)

function hash(values: number[], pos: number) {
  let key = 0
  for (let i = 0; i < block; i++) key = Math.imul(key, 357) + values[pos + i]
  return key >>> 0
}

// Banded Levenshtein from the first number to the end of either sequence.
// Only the remaining tail on the other side is free. -1 means outside the budget.
function distance(a: number[], b: number[], start = 0, length = b.length) {
  const n = Math.min(a.length, length)
  if (n < minLength) return -1
  const k = budget(n)
  let p = 0
  while (p < n && a[p] === b[start + p]) p++
  if (p === n) return 0
  const x = Math.min(a.length, n + k) - p, y = Math.min(length, n + k) - p
  const inf = k + 1
  let tail = inf
  let prev = new Int32Array(y + 1), curr = new Int32Array(y + 1)
  for (let j = 0; j <= Math.min(k, y); j++) prev[j] = j
  for (let i = 1; i <= x; i++) {
    const lo = Math.max(1, i - k), hi = Math.min(y, i + k)
    curr[lo - 1] = i <= k ? i : inf
    if (i + k <= y) prev[hi] = inf
    let best = inf
    for (let j = lo; j <= hi; j++) {
      const sub = prev[j - 1] + Number(a[p + i - 1] !== b[start + p + j - 1])
      curr[j] = Math.min(sub, curr[j - 1] + 1, prev[j] + 1)
      best = Math.min(best, curr[j])
    }
    if (hi === y) tail = Math.min(tail, curr[y])
    if (i === x) tail = Math.min(tail, best)
    if (best > k) break
    const temp = prev
    prev = curr
    curr = temp
  }
  return tail <= k ? tail : -1
}

function makeLookup(detector: SharedDetector) {
  const packed = detector.rerank ?? []
  const rows = [...packed, ...(detector.replay_extra ?? [])]
  function each(visit: (row: number, pos: number, n: number) => void) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (i >= packed.length) {
        if (row.length - 1 >= minLength) visit(i, 1, row.length - 1)
        continue
      }
      for (let pos = 1; pos < row.length;) {
        const n = row[pos++]
        if (!Number.isInteger(n) || n < minLength || n > row.length - pos) throw new Error('Invalid reference length.')
        visit(i, pos, n)
        pos += n
      }
    }
  }
  let size = 0, slots = 0, longest = 0
  each((_, __, n) => { size++; slots += budget(n) + 1; longest = Math.max(longest, n) })
  const Word = Math.max(rows.length, slots) < 65536 ? Uint16Array : Uint32Array
  const head = new Word(buckets), next = new Word(slots + 1)
  const ids = new Word(slots + 1), tags = new Uint16Array(slots + 1)
  const rowAt = new Word(size), start = new Uint32Array(size)
  let rowId = 0, slot = 0
  each((row, pos, n) => {
    rowAt[rowId] = row
    start[rowId] = pos
    // k edits cannot damage all k+1 disjoint blocks. One survives at a shift of at most k.
    for (let i = 0; i <= budget(n); i++) {
      const key = hash(rows[row], pos + i * block), bucket = key & (buckets - 1)
      tags[++slot] = key >>> 16
      ids[slot] = rowId
      next[slot] = head[bucket]
      head[bucket] = slot
    }
    rowId++
  })
  return (seq: number[], sample: number) => {
    if (seq.length < minLength) return
    const k = budget(Math.min(longest, seq.length))
    let winner: ReferenceMatch | undefined, bestId = size
    let checked: Set<number> | undefined
    for (let p = 0; p <= k * (block + 1); p++) {
      const key = hash(seq, p)
      for (let h = head[key & (buckets - 1)]; h; h = next[h]) {
        if (tags[h] !== key >>> 16) continue
        const id = ids[h]
        if (checked?.has(id)) continue
        checked ??= new Set()
        checked.add(id)
        const row = rowAt[id], pos = start[id], ref = rows[row]
        const extra = row >= packed.length
        const m = extra ? ref.length - 1 : ref[pos - 1]
        const edits = distance(seq, ref, pos, m)
        // Stable across hash table implementations: ties keep detector order.
        if (edits < 0 || (winner && (edits > winner.edits || (edits === winner.edits && id >= bestId)))) continue
        bestId = id
        winner = { sample, model: detector.model_ids[extra ? ref[0] : row], edits, reference_length: m, reply_length: seq.length }
      }
    }
    return winner
  }
}

const indexes = new WeakMap<SharedDetector, ReturnType<typeof makeLookup>>()

export function detectReplay(detector: SharedDetector, samples: number[][], diagnostics: { accepted: boolean }[]): Replay | null {
  let lookup = indexes.get(detector)
  if (!lookup) {
    lookup = makeLookup(detector)
    indexes.set(detector, lookup)
  }
  const references: ReferenceMatch[] = [], pairs: SamplePair[] = []
  for (const [i, a] of samples.entries()) {
    if (!diagnostics[i].accepted) continue
    const match = lookup(a, i + 1)
    if (match) references.push(match)
    for (let j = i + 1; j < samples.length; j++) {
      if (!diagnostics[j].accepted) continue
      const edits = distance(a, samples[j])
      if (edits >= 0) pairs.push({ a: i + 1, b: j + 1, length: Math.min(a.length, samples[j].length), edits })
    }
  }
  return references.length || pairs.length ? { references, pairs } : null
}
