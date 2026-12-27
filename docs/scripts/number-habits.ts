import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { countNumbers, parseNumbers, requestedNumbers } from '@lmfpd/shared/fingerprint-core.js'
import type { Plugin } from 'vite'

type Batch = {
  model: { id: string; display_name?: string; family_name: string }
  samples: { text: string; expected_count: number }[]
}

const moduleId = 'virtual:number-habits'
const resolvedId = `\0${moduleId}`
const referenceFile = resolve(import.meta.dirname, '../../data/unified_reference.jsonl')

/**
 * Serves `virtual:number-habits`: how often each reference model wrote each number from 1 to 355. Counted from the
 * reference bank at build time, so the figures in the docs always match the shipped data.
 */
export function numberHabits(): Plugin {
  return {
    name: 'number-habits',
    resolveId: source => source === moduleId ? resolvedId : undefined,
    async load(id) {
      if (id !== resolvedId) return
      this.addWatchFile(referenceFile)
      const models = new Map<string, { id: string; name: string; family: string; counts: number[] }>()
      for (const line of (await readFile(referenceFile, 'utf8')).split('\n')) {
        if (!line) continue
        const { model, samples } = JSON.parse(line) as Batch
        let entry = models.get(model.id)
        if (!entry) {
          entry = { id: model.id, name: model.display_name ?? model.id, family: model.family_name, counts: countNumbers([]) }
          models.set(model.id, entry)
        }
        const { counts } = entry
        for (const sample of samples) {
          countNumbers(requestedNumbers(parseNumbers(sample.text), sample.expected_count))
            .forEach((count: number, index: number) => { counts[index] += count })
        }
      }
      const sorted = [...models.values()].sort((a, b) => a.family.localeCompare(b.family) || a.id.localeCompare(b.id, 'en', { numeric: true }))
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(sorted))})`
    },
  }
}
