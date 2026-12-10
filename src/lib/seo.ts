import type { Metadata } from 'next'
import { localePath, type PageKey } from './paths'

const PRODUCTION_URL = 'https://www.soulpicturesms.com'

// The public URL of the site. A localhost value (copied from .env.local into the
// hosting settings) would send Google to addresses that do not exist, so it is ignored.
function resolveSiteUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '')
  if (!raw || /localhost|127\.0\.0\.1/i.test(raw)) return PRODUCTION_URL
  return raw
}

export const SITE_URL = resolveSiteUrl()
export const SITE_NAME = 'Soul Pictures'
export const DEFAULT_OG_IMAGE = '/images/hero/109-1778210786571.webp'

export function absoluteUrl(path: string): string {
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

/** canonical + hreflang links for a page (x-default points to English). */
export function pageAlternates(page: PageKey, locale: string, suffix = ''): Metadata['alternates'] {
  const en = absoluteUrl(localePath(page, 'en', suffix))
  const es = absoluteUrl(localePath(page, 'es', suffix))
  return {
    canonical: locale === 'es' ? es : en,
    languages: { en, es, 'x-default': en },
  }
}

interface PageMetaInput {
  page: PageKey
  locale: string
  title: string
  description: string
  /** Use the title as-is, without the "| Soul Pictures" suffix from the layout template. */
  absoluteTitle?: boolean
  suffix?: string
  image?: string
  type?: 'website' | 'article'
}

export function pageMetadata({
  page,
  locale,
  title,
  description,
  absoluteTitle = false,
  suffix = '',
  image,
  type = 'website',
}: PageMetaInput): Metadata {
  const isEs = locale === 'es'
  const url = absoluteUrl(localePath(page, locale, suffix))
  const ogImage = image || DEFAULT_OG_IMAGE
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: pageAlternates(page, locale, suffix),
    openGraph: {
      type,
      url,
      title,
      description,
      siteName: SITE_NAME,
      locale: isEs ? 'es_ES' : 'en_US',
      alternateLocale: isEs ? 'en_US' : 'es_ES',
      images: [{ url: ogImage }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImage],
    },
  }
}
