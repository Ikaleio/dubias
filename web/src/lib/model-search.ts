const normalize = (value: string) => value.toLowerCase().replace(/[\s._/-]+/g, '')

/** Matches name fragments in any order, keeping version digits together (5-5 = 5.5). */
export function modelMatcher(query: string) {
  const terms = query.replace(/(\d)[._-](?=\d)/g, '$1').split(/[\s._/-]+/).filter(Boolean).map(normalize)
  return (name: string) => {
    const normalized = normalize(name)
    return terms.every(term => normalized.includes(term))
  }
}
