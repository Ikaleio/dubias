interface ImportMetaEnv {
  /** The docs prefix, such as `/docs`, set from `site.config.ts` in `vite.config.ts`. */
  readonly VITE_DOCS_BASE: string
  /** The public origin, such as `https://lm.ikale.io`, set the same way. */
  readonly VITE_SITE_ORIGIN: string
}

/** Served by `scripts/number-habits.ts`. */
declare module 'virtual:number-habits' {
  /** `counts[n - 1]` is how often the model wrote `n` in its reference answers. */
  export type NumberHabit = { id: string; name: string; family: string; counts: number[] }
  const habits: NumberHabit[]
  export default habits
}
