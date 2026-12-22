import { coded } from '@lmfpd/shared/detection'

/** Milliseconds before retry `n` (from 1). Doubles from 1 s, or from 5 s when the upstream is overloaded. Retry-After wins; the cap is 60 s. */
export function retryDelay(n: number, status?: number, retryAfter?: string | null): number {
  const asked = Number(retryAfter) * 1000
  const first = status === 429 || (status ?? 0) >= 500 ? 5000 : 1000
  return Math.min(60_000, asked > 0 ? asked : first * 2 ** (n - 1))
}

// The longest accepted answers use 46 characters per requested number, thinking aloud included.
const maxCharactersPerNumber = 100
/** Ends an answer that keeps writing without finishing its list. Words between numbers restart the count, so the number cap misses such loops. */
export function stopLoop(text: string, expectedCount: number) {
  if (text.length > expectedCount * maxCharactersPerNumber) throw coded(`Stopped a looping answer after ${text.length} characters.`, 'incomplete')
}
