// Localized URL paths for every public page. Keep in sync with src/i18n/routing.ts.
// Safe to import from both server and client components.

export type Locale = 'en' | 'es'
export type PageKey = 'home' | 'portfolio' | 'about' | 'services' | 'blog' | 'contact'

export const PAGE_PATHS: Record<PageKey, Record<Locale, string>> = {
  home: { en: '', es: '' },
  portfolio: { en: '/portfolio', es: '/portafolio' },
  about: { en: '/about', es: '/nosotros' },
  services: { en: '/services', es: '/servicios' },
  blog: { en: '/blog', es: '/blog' },
  contact: { en: '/contact', es: '/contacto' },
}

function asLocale(locale: string): Locale {
  return locale === 'es' ? 'es' : 'en'
}

/** Path for a page in a locale, e.g. localePath('contact', 'es') → '/es/contacto'. */
export function localePath(page: PageKey, locale: string, suffix = ''): string {
  const l = asLocale(locale)
  return `/${l}${PAGE_PATHS[page][l]}${suffix}`
}

/** Same page in the other language, e.g. '/es/portafolio' → '/en/portfolio'. */
export function switchLocalePath(pathname: string, to: string): string {
  const target = asLocale(to)
  const match = pathname.match(/^\/(en|es)(\/.*)?$/)
  if (!match) return `/${target}`
  const from = match[1] as Locale
  const rest = match[2] ?? ''
  for (const page of Object.keys(PAGE_PATHS) as PageKey[]) {
    const base = PAGE_PATHS[page][from]
    if (!base) continue
    if (rest === base || rest.startsWith(`${base}/`)) {
      return `/${target}${PAGE_PATHS[page][target]}${rest.slice(base.length)}`
    }
  }
  return `/${target}${rest}`
}
