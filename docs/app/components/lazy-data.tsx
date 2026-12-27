import { lazy, Suspense, type ComponentProps } from 'react'

// Each of these brings tens of kilobytes of data, so only the pages that show one download it.
const BatchesTable = lazy(() => import('./batches-table'))
const NumberHabitsFigure = lazy(() => import('./number-habits-figure'))
const TokenizerClassesTable = lazy(() => import('./tokenizer-classes-table'))

const placeholder = <p className="text-fd-muted-foreground">…</p>

export function Batches() {
  return <Suspense fallback={placeholder}><BatchesTable /></Suspense>
}

export function NumberHabits(props: ComponentProps<typeof NumberHabitsFigure>) {
  return <Suspense fallback={placeholder}><NumberHabitsFigure {...props} /></Suspense>
}

export function TokenizerClasses(props: ComponentProps<typeof TokenizerClassesTable>) {
  return <Suspense fallback={placeholder}><TokenizerClassesTable {...props} /></Suspense>
}
