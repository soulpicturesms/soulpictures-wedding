import { getTranslations } from 'next-intl/server'
import type { Metadata } from 'next'
import { getWeddings, Wedding } from '@/lib/data'
import PortfolioGrid from '@/components/portfolio/PortfolioGrid'
import { pageMetadata } from '@/lib/seo'

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>
}): Promise<Metadata> {
  const { locale } = await params
  const isEs = locale === 'es'
  return pageMetadata({
    page: 'portfolio',
    locale,
    title: isEs ? 'Portafolio de Bodas en Punta Cana' : 'Punta Cana Wedding Portfolio',
    description: isEs
      ? 'Bodas reales en Punta Cana, Cap Cana y Bávaro: playa, resorts y momentos auténticos. Más de 2.000 bodas fotografiadas en República Dominicana.'
      : 'Real destination weddings in Punta Cana, Cap Cana and Bávaro: beaches, resorts and authentic moments. 2,000+ weddings photographed in the Dominican Republic.',
  })
}

export default async function PortfolioPage({
  params,
}: {
  params: Promise<{ locale: string }>
}) {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'portfolio' })
  const weddings = await getWeddings()

  return (
    <>
      {/* Header */}
      <section className="pt-32 pb-16 bg-neutral-900 text-center">
        <p className="text-[#C9A96E] text-xs tracking-[0.4em] uppercase mb-4">Soul Pictures</p>
        <h1 className="font-playfair text-5xl md:text-6xl text-white font-light mb-4">{t('title')}</h1>
        <p className="text-white/50 text-lg max-w-xl mx-auto">{t('subtitle')}</p>
      </section>

      {/* Intro text: tells visitors and search engines what this page covers */}
      <section className="bg-neutral-900 pb-16 px-6">
        <div className="max-w-3xl mx-auto text-center text-white/55 text-base leading-relaxed space-y-4">
          {locale === 'es' ? (
            <>
              <p>
                Cada boda de esta galería es una historia real fotografiada en Punta Cana, Cap Cana y Bávaro: ceremonias
                frente al mar, celebraciones en los mejores resorts de República Dominicana y retratos al atardecer en la playa.
              </p>
              <p>
                Con más de 2.000 bodas a nuestras espaldas, combinamos fotografía y video con un estilo natural y atemporal,
                para que revivan cada emoción tal como la sintieron.
              </p>
            </>
          ) : (
            <>
              <p>
                Every wedding in this gallery is a real story photographed in Punta Cana, Cap Cana and Bávaro: oceanfront
                ceremonies, celebrations at the Dominican Republic’s finest resorts and sunset portraits on the beach.
              </p>
              <p>
                With more than 2,000 weddings behind us, we combine photography and video in a natural, timeless style, so
                you can relive every emotion exactly as you felt it.
              </p>
            </>
          )}
        </div>
      </section>

      <PortfolioGrid
        weddings={weddings}
        locale={locale}
        filterAllLabel={t('filterAll')}
        bookLabel={t('viewGallery')}
      />
    </>
  )
}
