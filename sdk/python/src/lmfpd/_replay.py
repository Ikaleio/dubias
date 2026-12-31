"""Compare scored sequences from the start, allowing an unused tail on either side."""

from __future__ import annotations

from typing import Any, Sequence

from ._types import ReferenceMatch, Replay, SamplePair


def _distance(a: Sequence[int], b: Sequence[int]) -> int | None:
    n = min(len(a), len(b))
    if n < 80:
        return None
    k = n // 50
    p = 0
    while p < n and a[p] == b[p]:
        p += 1
    if p == n:
        return 0
    x, y = min(len(a), n + k) - p, min(len(b), n + k) - p
    inf = tail = k + 1
    prev, curr = list(range(y + 1)), [0] * (y + 1)
    for i in range(1, x + 1):
        lo, hi = max(1, i - k), min(y, i + k)
        curr[lo - 1] = min(i, inf)
        if i + k <= y:
            prev[hi] = inf
        best = inf
        for j in range(lo, hi + 1):
            sub = prev[j - 1] + int(a[p + i - 1] != b[p + j - 1])
            curr[j] = min(sub, curr[j - 1] + 1, prev[j] + 1)
            best = min(best, curr[j])
        if hi == y:
            tail = min(tail, curr[y])
        if i == x:
            tail = min(tail, best)
        if best > k:
            break
        prev, curr = curr, prev
    return tail if tail <= k else None


class ReplayIndex:
    def __init__(self, detector: dict[str, Any]):
        self._rows: list[tuple[str, Sequence[int]]] = []
        self._blocks: dict[tuple[int, ...], list[int]] = {}
        self._longest = 0
        models = detector["model_ids"]
        for model, row in enumerate(detector.get("rerank") or []):
            pos = 1
            while pos < len(row):
                n = int(row[pos])
                pos += 1
                if n < 80 or n > len(row) - pos:
                    raise ValueError("Invalid replay reference length.")
                self._add(models[model], row[pos:pos + n])
                pos += n
        for row in detector.get("replay_extra", []):
            if len(row) < 81 or not 0 <= row[0] < len(models):
                raise ValueError("Invalid replay reference.")
            self._add(models[int(row[0])], row[1:])

    def _add(self, model: str, seq: Sequence[int]) -> None:
        idx = len(self._rows)
        self._rows.append((model, seq))
        self._longest = max(self._longest, len(seq))
        # At least one of k+1 disjoint blocks survives k edits.
        for pos in range(0, 8 * (1 + len(seq) // 50), 8):
            self._blocks.setdefault(tuple(map(int, seq[pos:pos + 8])), []).append(idx)

    def _lookup(self, seq: list[int], sample: int) -> ReferenceMatch | None:
        if len(seq) < 80:
            return None
        k = min(len(seq), self._longest) // 50
        candidates: set[int] = set()
        for pos in range(9 * k + 1):
            candidates.update(self._blocks.get(tuple(seq[pos:pos + 8]), ()))
        best = None
        for idx in candidates:
            edits = _distance(seq, self._rows[idx][1])
            if edits is not None and (best is None or (edits, idx) < best):
                best = edits, idx
        if best is None:
            return None
        edits, idx = best
        model, ref = self._rows[idx]
        return {"sample": sample, "model": model, "reply_length": len(seq), "reference_length": len(ref),
                "edits": edits}

    def check(self, samples: list[list[int]]) -> Replay | None:
        references: list[ReferenceMatch] = []
        pairs: list[SamplePair] = []
        for i, a in enumerate(samples):
            match = self._lookup(a, i + 1)
            if match is not None:
                references.append(match)
            for j in range(i + 1, len(samples)):
                b = samples[j]
                edits = _distance(a, b)
                if edits is not None:
                    pairs.append({"a": i + 1, "b": j + 1, "length": min(len(a), len(b)), "edits": edits})
        return {"references": references, "pairs": pairs} if references or pairs else None
