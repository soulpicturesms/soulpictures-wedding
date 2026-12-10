import type { MetadataRoute } from 'next'
import { adminClient } from '@/lib/supabase/admin'
import { absoluteUrl } from '@/lib/seo'
import { localePath, type PageKey } from '@/lib/paths'

// Regenerate at most once an hour so new blog posts appear without a redeploy.
export const revalidate = 3600

const STATIC_PAGES: { page: PageKey; priority: number; changeFrequency: 'weekly' | 'monthly' }[] = [
  { page: 'home', priority: 1.0, changeFrequency: 'weekly' },
  { page: 'portfolio', priority: 0.9, changeFrequency: 'weekly' },
  { page: 'services', priority: 0.9, changeFrequency: 'monthly' },
  { page: 'about', priority: 0.7, changeFrequency: 'monthly' },
  { page: 'contact', priority: 0.8, changeFrequency: 'monthly' },
  { page: 'blog', priority: 0.8, changeFrequency: 'weekly' },
]

function bothLanguages(page: PageKey, suffix = '') {
  return {
    languages: {
      en: absoluteUrl(localePath(page, 'en', suffix)),
      es: absoluteUrl(localePath(page, 'es', suffix)),
    },
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = []

  for (const { page, priority, changeFrequency } of STATIC_PAGES) {
    for (const locale of ['en', 'es'] as const) {
      entries.push({
        url: absoluteUrl(localePath(page, locale)),
        changeFrequency,
        priority: locale === 'en' ? priority : Math.max(priority - 0.1, 0.1),
        alternates: bothLanguages(page),
      })
    }
  }

  try {
    const { data } = await adminClient()
      .from('blog_posts')
      .select('slug, published_at, created_at')
      .eq('published', true)
    for (const row of (data ?? []) as { slug: string; published_at: string | null; created_at: string }[]) {
      if (!row.slug) continue
      const suffix = `/${row.slug}`
      for (const locale of ['en', 'es'] as const) {
        entries.push({
          url: absoluteUrl(localePath('blog', locale, suffix)),
          lastModified: new Date(row.published_at || row.created_at),
          changeFrequency: 'monthly',
          priority: 0.7,
          alternates: bothLanguages('blog', suffix),
        })
      }
    }
  } catch {
    // Blog unavailable: the sitemap still lists the main pages.
  }

  return entries
}
