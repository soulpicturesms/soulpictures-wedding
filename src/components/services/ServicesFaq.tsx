const FAQ = {
  en: [
    {
      q: 'Do you cover weddings at every resort in Punta Cana?',
      a: 'Yes. We photograph and film weddings at resorts and venues across Punta Cana, Bávaro, Cap Cana and the rest of the Dominican Republic’s east coast, from beach ceremonies to private villas.',
    },
    {
      q: 'Can we book photography only, video only, or both?',
      a: 'Every package is available as photography only, video only, or photo and video together. One dedicated team handles both, with no subcontracting.',
    },
    {
      q: 'When will we receive our photos and videos?',
      a: 'The Basic and Classic packages are delivered within 15 days, and the Essential and VIP packages within 30 days, in a private online gallery.',
    },
    {
      q: 'Do you speak English?',
      a: 'Yes. We are a bilingual team (English and Spanish), so you can communicate with us comfortably before, during and after your wedding.',
    },
    {
      q: 'Can we customize a package?',
      a: 'Absolutely. You can add, remove or change any element, or build your own package from scratch. Extra hours, drone footage, a second photographer, a welcome dinner and more can be added.',
    },
    {
      q: 'Do we need a second photographer?',
      a: 'For weddings with more than 65 guests we recommend adding a second photographer, so you get more images and different angles of every moment.',
    },
    {
      q: 'How do we book?',
      a: 'Confirm your wedding date with your hotel, then check our availability through the quote form or WhatsApp. We always recommend a short call to get to know each other and plan every detail.',
    },
  ],
  es: [
    {
      q: '¿Cubren bodas en todos los resorts de Punta Cana?',
      a: 'Sí. Fotografiamos y filmamos bodas en resorts y venues de Punta Cana, Bávaro, Cap Cana y el resto de la costa este de República Dominicana, desde ceremonias en la playa hasta villas privadas.',
    },
    {
      q: '¿Podemos contratar solo foto, solo video o ambos?',
      a: 'Todos los paquetes están disponibles como solo fotografía, solo video o foto y video juntos. Un solo equipo se encarga de ambos, sin subcontratar.',
    },
    {
      q: '¿Cuándo recibimos las fotos y los videos?',
      a: 'Los paquetes Basic y Classic se entregan en 15 días, y los paquetes Essential y VIP en 30 días, en una galería privada en línea.',
    },
    {
      q: '¿Hablan inglés?',
      a: 'Sí. Somos un equipo bilingüe (español e inglés), para que puedan comunicarse con total comodidad antes, durante y después de la boda.',
    },
    {
      q: '¿Podemos personalizar un paquete?',
      a: 'Por supuesto. Pueden agregar, quitar o cambiar cualquier elemento, o crear su propio paquete desde cero. Se pueden sumar horas extra, tomas con dron, un segundo fotógrafo, la cena de bienvenida y más.',
    },
    {
      q: '¿Necesitamos un segundo fotógrafo?',
      a: 'Para bodas de más de 65 invitados recomendamos sumar un segundo fotógrafo: tendrán más imágenes y ángulos diferentes de cada momento.',
    },
    {
      q: '¿Cómo reservamos?',
      a: 'Confirmen la fecha de la boda con su hotel y consulten nuestra disponibilidad en el formulario de cotización o por WhatsApp. Siempre recomendamos una breve llamada para conocernos y planificar cada detalle.',
    },
  ],
}

export default function ServicesFaq({ locale }: { locale: string }) {
  const isEs = locale === 'es'
  const items = isEs ? FAQ.es : FAQ.en
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  }

  return (
    <section className="py-24 bg-neutral-950 border-t border-white/5">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
      <div className="max-w-3xl mx-auto px-6 lg:px-8">
        <div className="text-center mb-14">
          <p className="text-[#C9A96E] text-xs tracking-[0.4em] uppercase mb-4">
            {isEs ? 'Preguntas frecuentes' : 'Frequently asked questions'}
          </p>
          <h2 className="font-playfair text-4xl text-white font-light">
            {isEs ? 'Todo sobre tu boda en Punta Cana' : 'Your Punta Cana wedding, answered'}
          </h2>
        </div>
        <div className="divide-y divide-white/10 border-y border-white/10">
          {items.map(({ q, a }) => (
            <details key={q} className="group py-6">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-white/90 font-playfair text-lg">
                <h3 className="font-light">{q}</h3>
                <span className="text-[#C9A96E] text-xl transition-transform duration-200 group-open:rotate-45">+</span>
              </summary>
              <p className="mt-4 text-white/55 text-sm leading-relaxed">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}
