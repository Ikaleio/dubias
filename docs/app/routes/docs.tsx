import { use, type ComponentProps } from 'react'
import { useFumadocsLoader } from 'fumadocs-core/source/client'
import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { DocsBody, DocsPage, MarkdownCopyButton, ViewOptionsPopover } from 'fumadocs-ui/layouts/docs/page'
import type { Route } from './+types/docs'
import { OpenAPIPage } from '@/components/api-page'
import { DocsBar } from '@/components/docs-bar'
import { useMDXComponents } from '@/components/mdx'
import { SiteHeader } from '@/components/site-header'
import type { Locale } from '@/lib/i18n'
import { layoutOptions, siteText } from '@/lib/layout.shared'
import { openapi } from '@/lib/openapi.server'
import { docsBase, pageImageUrl, pageMarkdownUrl, repository, repositoryUrl, siteOrigin } from '@/lib/shared'
import { docs, source } from '@/lib/source'
import { localeOf } from '@/lib/urls'

export async function loader({ params, request }: Route.LoaderArgs) {
  const locale = localeOf(new URL(request.url).pathname, docsBase)
  const slugs = params['*'].split('/').filter(segment => segment.length > 0)
  const page = source.getPage(slugs, locale)
  if (!page) throw new Response('Not found', { status: 404 })
  const { lastModified } = await page.data.load()
  // Generated API pages carry `_openapi`; their schema is resolved here so the browser never parses the spec file.
  const openapiData = '_openapi' in page.data && page.data._openapi ? await openapi.preloadOpenAPIPage(page) : null
  return {
    openapiData,
    locale,
    home: slugs.length === 0,
    path: page.path,
    url: page.url,
    title: page.data.title,
    description: page.data.description ?? '',
    markdownUrl: pageMarkdownUrl(page),
    imageUrl: pageImageUrl(page),
    lastModified: lastModified?.toISOString() ?? null,
    pageTree: await source.serializePageTree(source.getPageTree(locale)),
  }
}

export function meta({ loaderData }: Route.MetaArgs) {
  const image = `${siteOrigin}${loaderData.imageUrl}`
  return [
    { title: loaderData.home ? loaderData.title : `${loaderData.title} · Dubias` },
    { name: 'description', content: loaderData.description },
    { property: 'og:title', content: loaderData.title },
    { property: 'og:description', content: loaderData.description },
    { property: 'og:url', content: `${siteOrigin}${loaderData.url}` },
    { property: 'og:image', content: image },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:image', content: image },
  ]
}

type OpenAPIData = Awaited<ReturnType<typeof openapi.preloadOpenAPIPage>> | null

type ContentProps = { home: boolean; locale: Locale; path: string; markdownUrl: string; lastModified: string | null; openapiData: OpenAPIData }

/** Quiet page actions beside the title, so the first thing under a heading is the text. */
const pageAction = 'h-8 border-transparent bg-transparent px-2 text-xs font-normal text-fd-muted-foreground shadow-none hover:bg-fd-accent hover:text-fd-foreground'

/** The date follows the page's language; Fumadocs' own component follows the browser's. */
function LastUpdated({ locale, value }: { locale: Locale; value: string }) {
  const date = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'long', timeZone: 'Asia/Shanghai' }).format(new Date(value))
  return <p className="text-sm text-fd-muted-foreground">{siteText[locale].lastUpdated.replace('{date}', date)}</p>
}

function Content({ home, locale, path, markdownUrl, lastModified, openapiData }: ContentProps) {
  const page = docs.getPage(path)
  if (!page) throw new Error(`Unknown page: ${path}`)
  const { toc } = use(page.load())
  const Body = page.body
  return (
    <DocsPage
      toc={home ? [] : toc}
      full={page.full}
      breadcrumb={{ enabled: false }}
      className={`sm:px-6 md:px-8 md:pt-10 xl:pt-10 ${page.full ? '' : 'max-w-[832px]'}`}
    >
      {/* The home page writes its own heading. */}
      {!home && (
        <header className="mb-2 grid gap-2">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <h1 className="text-doc-title">{page.title}</h1>
            <div className="-mx-2 flex items-center sm:mx-0">
              <MarkdownCopyButton markdownUrl={markdownUrl} className={pageAction} />
              <ViewOptionsPopover
                markdownUrl={markdownUrl}
                githubUrl={`${repositoryUrl}/blob/${repository.branch}/${repository.contentDir}/${path}`}
                className={pageAction}
              />
            </div>
          </div>
          {page.description && <p className="text-base leading-relaxed text-pretty text-fd-muted-foreground">{page.description}</p>}
        </header>
      )}
      <DocsBody>
        <Body components={useMDXComponents(openapiData
          ? { OpenAPIPage: (props: ComponentProps<typeof OpenAPIPage>) => <OpenAPIPage {...openapiData} {...props} /> }
          : undefined)} />
      </DocsBody>
      {lastModified && <LastUpdated locale={locale} value={lastModified} />}
    </DocsPage>
  )
}

export default function Page({ loaderData }: Route.ComponentProps) {
  const { home, locale, path, markdownUrl, lastModified, pageTree, openapiData } = useFumadocsLoader(loaderData)
  return (
    <>
      <SiteHeader locale={locale} />
      <DocsLayout {...layoutOptions} tree={pageTree} slots={{ header: DocsBar }} sidebar={{ collapsible: false }}>
        <Content home={home} locale={locale} path={path} markdownUrl={markdownUrl} lastModified={lastModified} openapiData={openapiData} />
      </DocsLayout>
    </>
  )
}
