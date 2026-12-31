import { packGroup } from '../shared/rerank'
import { challengeGroups, type ReferenceRow } from '../shared/builder'

export const ENVIRONMENTS = Array.from({ length: 12 }, (_, i) => i + 1)
export const environmentName = (environment: number) => `environment-${String(environment).padStart(2, '0')}`
export const baseCondition = (condition: string) => condition.split(':', 1)[0].split('-e', 1)[0].split('-p', 1)[0]
export type ReferenceGroup = { id: string; model: string; environment: number; row_ids: string[];
  recorded_conditions: string[]; reasoning_efforts: (string | null)[] }

export function referencePanel(rows: ReferenceRow[], ids: string[]): ReferenceGroup[] {
  return ids.flatMap(model => {
    const own = rows.filter(row => row.source === model)
    return ENVIRONMENTS.flatMap(environment => {
      const condition = environmentName(environment)
      const queries = Array.from({ length: 3 }, (_, i) => `query-${String(environment * 3 - 2 + i).padStart(2, '0')}`)
      const groups = challengeGroups(own, queries)
      if (!groups.length) throw new Error(`Missing reference challenge: ${model}, ${queries.find(id => !own.some(r => r.challenge_id === id))}.`)
      const valid = new RegExp(`^${condition}(?:-[pe][0-9a-f]{12})?(?::.*)?$`)
      return groups.map((members, index) => {
        if (members.some(row => !valid.test(row.condition_id))) {
          throw new Error(`Reference condition mismatch: ${model}, ${condition}.`)
        }
        return {
          id: [model, condition, ...(index ? [members[0].batch_id] : [])].join(':'), model, environment,
          row_ids: members.map(row => row.row_id), recorded_conditions: members.map(row => row.condition_id),
          reasoning_efforts: members.map(row => row.reasoning_effort),
        }
      })
    })
  })
}

/** Preserve answers not in any complete triple for replay checks without changing the ranker. */
export function replayExtras(ids: string[], rows: ReferenceRow[], panel: ReferenceGroup[]) {
  const used = new Set(panel.flatMap(g => g.row_ids))
  return rows.filter(row => !used.has(row.row_id)).map(row => [ids.indexOf(row.source), ...row.numbers])
}

/** Each row starts with its number of triples, in model order. Only training rows are eligible. */
export function packReferences(ids: string[], rows: ReferenceRow[], panel: ReferenceGroup[]) {
  const byId = new Map(rows.map(row => [row.row_id, row.numbers]))
  return ids.map(id => {
    const groups = panel.filter(group => group.model === id)
    if (!groups.length) throw new Error(`No training groups for ${id}.`)
    return [groups.length, ...groups.flatMap(group => packGroup(group.row_ids.map(key => byId.get(key)!)))]
  })
}
