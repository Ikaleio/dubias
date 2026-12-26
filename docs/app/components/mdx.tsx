import { Accordion, Accordions } from 'fumadocs-ui/components/accordion'
import { File, Files, Folder } from 'fumadocs-ui/components/files'
import { ImageZoom } from 'fumadocs-ui/components/image-zoom'
import { Step, Steps } from 'fumadocs-ui/components/steps'
import { Tab, Tabs } from 'fumadocs-ui/components/tabs'
import { TypeTable } from 'fumadocs-ui/components/type-table'
import defaultMdxComponents from 'fumadocs-ui/mdx'
import type { MDXComponents } from 'mdx/types'
import { Callout } from './callout'
import { Choice, Choices, DetectButton } from './home'
import { Batches, NumberHabits, TokenizerClasses } from './lazy-data'
import { Mermaid } from './mermaid'

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    img: props => <ImageZoom {...props} />,
    Accordion,
    Accordions,
    Batches,
    Callout,
    Choice,
    Choices,
    DetectButton,
    File,
    Files,
    Folder,
    Mermaid,
    NumberHabits,
    Step,
    Steps,
    // Tabs form one card, with the panel on the same surface instead of a nested one.
    Tab: props => <Tab {...props} className="rounded-none bg-transparent text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-fd-ring" />,
    Tabs: props => <Tabs {...props} className="rounded-(--radius-card) bg-fd-card [&>[role=tablist]]:border-b" />,
    TokenizerClasses,
    TypeTable,
    ...components,
  } satisfies MDXComponents
}

export const useMDXComponents = getMDXComponents

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>
}
