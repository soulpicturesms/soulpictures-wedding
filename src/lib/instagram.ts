import OpenAI from 'openai'
import { Resend } from 'resend'
import { adminClient } from '@/lib/supabase/admin'
import { SITE_URL } from '@/lib/seo'

const GRAPH = 'https://graph.facebook.com/v27.0'

/** Bump when the image design changes, so CDN-cached renders are not reused. */
const DESIGN_VERSION = '3'

/** Instagram professional account @soulpicturesms (linked to the "Soul Pictures MS" page). */
export const IG_USER_ID = process.env.INSTAGRAM_USER_ID || '17841405452946692'

export function igToken(): string {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN
  if (!token) throw new Error('INSTAGRAM_ACCESS_TOKEN is not configured')
  return token
}

// ── Graph API ────────────────────────────────────────────────────────────────

async function graph<T>(path: string, method: 'GET' | 'POST', params: Record<string, string>): Promise<T> {
  const body = new URLSearchParams({ ...params, access_token: igToken() })
  const res = method === 'GET'
    ? await fetch(`${GRAPH}/${path}?${body}`, { cache: 'no-store' })
    : await fetch(`${GRAPH}/${path}`, { method: 'POST', body, cache: 'no-store' })
  const json = await res.json()
  if (!res.ok || json.error) {
    const msg = json?.error?.message || `HTTP ${res.status}`
    throw new Error(`Instagram API (${path}): ${msg}`)
  }
  return json as T
}

/** Timestamp of the most recent feed post, or null. */
export async function lastFeedPostAt(): Promise<Date | null> {
  const r = await graph<{ data: { timestamp: string }[] }>(`${IG_USER_ID}/media`, 'GET', {
    fields: 'timestamp',
    limit: '1',
  })
  return r.data?.[0]?.timestamp ? new Date(r.data[0].timestamp) : null
}

async function waitUntilReady(creationId: string) {
  for (let i = 0; i < 30; i++) {
    const r = await graph<{ status_code: string }>(creationId, 'GET', { fields: 'status_code' })
    if (r.status_code === 'FINISHED') return
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') {
      throw new Error(`Media container ${creationId} failed: ${r.status_code}`)
    }
    await new Promise(res => setTimeout(res, 2000))
  }
  throw new Error(`Media container ${creationId} not ready after 60s`)
}

async function publishContainer(creationId: string) {
  await waitUntilReady(creationId)
  const { id } = await graph<{ id: string }>(`${IG_USER_ID}/media_publish`, 'POST', { creation_id: creationId })
  return id
}

/** Feed post: a carousel when there are 2+ images, otherwise a single image. */
export async function publishFeed(imageUrls: string[], caption: string) {
  if (imageUrls.length === 1) {
    const { id } = await graph<{ id: string }>(`${IG_USER_ID}/media`, 'POST', { image_url: imageUrls[0], caption })
    return publishContainer(id)
  }
  const children: string[] = []
  for (const image_url of imageUrls.slice(0, 10)) {
    const { id } = await graph<{ id: string }>(`${IG_USER_ID}/media`, 'POST', { image_url, is_carousel_item: 'true' })
    children.push(id)
  }
  for (const id of children) await waitUntilReady(id)
  const { id } = await graph<{ id: string }>(`${IG_USER_ID}/media`, 'POST', {
    media_type: 'CAROUSEL',
    children: children.join(','),
    caption,
  })
  return publishContainer(id)
}

export async function publishStory(imageUrl: string) {
  const { id } = await graph<{ id: string }>(`${IG_USER_ID}/media`, 'POST', { image_url: imageUrl, media_type: 'STORIES' })
  return publishContainer(id)
}

// ── Dates ────────────────────────────────────────────────────────────────────

/** Day number in Dominican Republic time (UTC-4, no DST). */
export function drDay(date = new Date()) {
  return Math.floor((date.getTime() - 4 * 3600_000) / 86400_000)
}

/** Calendar date (YYYY-MM-DD) for a DR day number. */
export function drDate(day: number) {
  return new Date(day * 86400_000).toISOString().slice(0, 10)
}

// ── Photo selection ──────────────────────────────────────────────────────────

export type Wedding = {
  id: string; couple_name: string; venue: string; year: string; cover: string; photos: string[]
  /** Candidate first slides: ⭐ photos, else the portfolio cover. */
  covers: string[]
}

export type DailyPick = {
  wedding: Wedding
  carousel: string[]
  stories: string[]
  /** e.g. "3/7 · visit 2" for the admin preview */
  rotation: string
}

const CAROUSEL_SIZE = 5
const STORIES_PER_DAY = 2

function absolute(src: string) {
  return src.startsWith('/') ? `${SITE_URL}${src}` : src
}

/** Reads width/height from the first bytes of a WebP file (no full download). */
function webpDims(b: Buffer): { w: number; h: number } | null {
  if (b.length < 30 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null
  const chunk = b.toString('ascii', 12, 16)
  if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) }
  if (chunk === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff }
  if (chunk === 'VP8L') {
    return { w: 1 + ((b[22] | (b[23] << 8)) & 0x3fff), h: 1 + (((b[23] >> 6) | (b[24] << 2) | (b[25] << 10)) & 0x3fff) }
  }
  return null
}

const orientationCache = new Map<string, boolean>()

async function isVertical(src: string): Promise<boolean> {
  const cached = orientationCache.get(src)
  if (cached !== undefined) return cached
  let vertical = false
  try {
    const res = await fetch(absolute(src), { headers: { Range: 'bytes=0-63' } })
    const dims = webpDims(Buffer.from(await res.arrayBuffer()))
    vertical = dims ? dims.h > dims.w : false
  } catch {}
  orientationCache.set(src, vertical)
  return vertical
}

/** Instagram photo preferences, stored in section_photos under these section keys. */
export const IG_EXCLUDE = 'ig_exclude'
export const IG_STAR = 'ig_star'

export async function loadIgPrefs() {
  const { data, error } = await adminClient()
    .from('section_photos')
    .select('section, url')
    .in('section', [IG_EXCLUDE, IG_STAR])
  if (error) throw new Error(`Supabase: ${error.message}`)
  const excluded = new Set<string>()
  const starred = new Set<string>()
  for (const r of data ?? []) (r.section === IG_EXCLUDE ? excluded : starred).add(r.url)
  return { excluded, starred }
}

async function loadWeddings(): Promise<Wedding[]> {
  const [{ data, error }, { excluded, starred }] = await Promise.all([
    adminClient()
      .from('weddings')
      .select('id, couple_name, venue, year, cover, photos')
      .eq('visible', true)
      .order('id'),
    loadIgPrefs(),
  ])
  if (error) throw new Error(`Supabase: ${error.message}`)
  const weddings = (data ?? [])
    .map(w => {
      const photos = [...new Set<string>((w.photos ?? []).filter(Boolean))].filter(p => !excluded.has(p))
      const fav = photos.filter(p => starred.has(p))
      const covers = fav.length ? fav : w.cover && photos.includes(w.cover) ? [w.cover] : []
      return { ...w, photos, covers } as Wedding
    })
    .filter(w => w.photos.length > 0)
  if (!weddings.length) throw new Error('No visible weddings with photos')
  return weddings
}

/**
 * Deterministic daily rotation, no database bookkeeping needed.
 * Each day features one wedding (weddings take turns); each visit to a wedding
 * moves on to its next photos: a carousel of up to 5 + 2 stories (vertical photos preferred).
 * The first slide (grid thumbnail) is one of the wedding's ⭐ photos, else its portfolio cover.
 * Photos marked ✕ in the admin are never used.
 */
export async function pickForDay(day: number, weddingsInput?: Wedding[]): Promise<DailyPick> {
  const weddings = weddingsInput ?? await loadWeddings()
  const W = weddings.length
  const slot = ((day % W) + W) % W
  const visit = Math.floor(day / W)
  const wedding = weddings[slot]
  const n = wedding.photos.length

  const cover = wedding.covers.length ? wedding.covers[((visit % wedding.covers.length) + wedding.covers.length) % wedding.covers.length] : null
  const pool = cover ? wedding.photos.filter(p => p !== cover) : wedding.photos
  const m = pool.length
  const perVisit = CAROUSEL_SIZE + STORIES_PER_DAY
  const start = m ? (((visit * perVisit) % m) + m) % m : 0
  const ordered = Array.from({ length: m }, (_, k) => pool[(start + k) % m])

  let carousel: string[]
  if (cover) {
    carousel = [cover, ...ordered.slice(0, Math.min(CAROUSEL_SIZE, n) - 1)]
  } else {
    carousel = ordered.slice(0, Math.min(CAROUSEL_SIZE, n))
    // Without a chosen cover, a vertical photo makes a stronger first slide.
    const carouselVertical = await Promise.all(carousel.map(isVertical))
    const coverIdx = carouselVertical.indexOf(true)
    if (coverIdx > 0) carousel.unshift(...carousel.splice(coverIdx, 1))
  }
  const rest = ordered.filter(p => !carousel.includes(p))
  const restVertical = await Promise.all(rest.map(isVertical))
  const stories = [
    ...rest.filter((_, k) => restVertical[k]),
    ...rest.filter((_, k) => !restVertical[k]),
    ...carousel.slice(1),
  ].slice(0, STORIES_PER_DAY)

  return { wedding, carousel, stories, rotation: `boda ${slot + 1} de ${W}` }
}

/** Picks for several consecutive days with a single database read. */
export async function pickForDays(firstDay: number, count: number) {
  const weddings = await loadWeddings()
  return Promise.all(Array.from({ length: count }, (_, i) => pickForDay(firstDay + i, weddings)))
}

/** Public JPEG URL Instagram can fetch (Instagram does not accept WebP). */
export function jpegUrl(src: string, format: 'feed' | 'story') {
  return `${SITE_URL}/api/instagram/image?v=${DESIGN_VERSION}&format=${format}&src=${encodeURIComponent(src)}`
}

/** Last OpenAI error (shown in the admin preview to explain fixed-phrase captions). */
export let lastCaptionError: string | null = null

// ── Captions ─────────────────────────────────────────────────────────────────

const CORE_TAGS = ['#puntacanawedding', '#puntacanaweddingphotographer', '#destinationwedding', '#soulpictures']
const TAG_POOL = [
  '#dominicanrepublicwedding', '#capcana', '#bavaro', '#beachwedding', '#caribbeanwedding',
  '#weddingphotographer', '#destinationweddingphotographer', '#bodaenlaplaya', '#bodapuntacana',
  '#weddinginspiration', '#bridetobe', '#engaged', '#puntacana', '#weddingvideographer',
  '#luxurywedding', '#tropicalwedding', '#weddingday', '#justmarried', '#beachbride', '#bodadedestino',
]

function hashtags(day: number, venue: string) {
  const picked: string[] = []
  for (let k = 0; picked.length < 10 && k < TAG_POOL.length; k++) {
    picked.push(TAG_POOL[(day * 7 + k * 3) % TAG_POOL.length])
  }
  const venueTag = venue ? '#' + venue.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '') : ''
  return [...new Set([...CORE_TAGS, ...(venueTag.length > 3 ? [venueTag] : []), ...picked])].join(' ')
}

const FALLBACKS: [string, string][] = [
  ['Some moments only happen once. We are there to keep them forever.', 'Hay momentos que pasan una sola vez. Nosotros estamos para guardarlos para siempre.'],
  ['Barefoot in the sand, with the Caribbean as your witness.', 'Descalzos en la arena, con el Caribe como testigo.'],
  ['Real emotions, real light, real love.', 'Emociones reales, luz real, amor real.'],
  ['Your story, told through light.', 'Tu historia, contada con luz.'],
  ['The little details become the biggest memories.', 'Los pequeños detalles se convierten en los recuerdos más grandes.'],
  ['Golden hour, salty air and a love worth remembering.', 'Hora dorada, brisa del mar y un amor que vale la pena recordar.'],
  ['Not posed. Just felt.', 'Nada posado. Todo sentido.'],
  ['The day goes by in a blink. The photographs stay for a lifetime.', 'El día pasa en un parpadeo. Las fotos se quedan para toda la vida.'],
  ['Where the palm trees meet forever.', 'Donde las palmeras se encuentran con el para siempre.'],
  ['Every glance, every laugh, every tear — kept.', 'Cada mirada, cada risa, cada lágrima — guardadas.'],
  ['A love story written by the sea.', 'Una historia de amor escrita junto al mar.'],
  ['We don\'t just take photos. We keep feelings.', 'No solo tomamos fotos. Guardamos sentimientos.'],
]

const CTAS: [string, string][] = [
  ['Planning your Punta Cana wedding? Check our availability — link in bio.', '¿Planeando tu boda en Punta Cana? Consulta nuestra disponibilidad — enlace en la bio.'],
  ['Dates for next season are filling up. Message us or visit soulpicturesms.com', 'Las fechas de la próxima temporada se están llenando. Escríbenos o visita soulpicturesms.com'],
  ['Photo & video for destination weddings — 2,000+ weddings captured.', 'Foto y video para bodas de destino — más de 2.000 bodas.'],
]

function fallbackCaption(venue: string, day: number, slides: number) {
  const pick = <T,>(arr: T[], salt = 0) => arr[(((day + salt) % arr.length) + arr.length) % arr.length]
  const [en, es] = pick(FALLBACKS)
  const [ctaEn, ctaEs] = pick(CTAS, 1)
  const where = `📍 ${venue || 'Punta Cana, Dominican Republic'}`
  const swipe = slides > 1 ? '\n\nSwipe → / Desliza →' : ''
  return `${en}\n${where}\n\n${es}${swipe}\n\n${ctaEn}\n${ctaEs}\n.\n.\n${hashtags(day, venue)}`
}

export async function buildCaption(wedding: Wedding, day: number, slides = 1): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) return fallbackCaption(wedding.venue, day, slides)
  try {
    const openai = new OpenAI({ apiKey })
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      max_tokens: 500,
      temperature: 0.9,
      messages: [
        {
          role: 'system',
          content:
            'You write Instagram captions for Soul Pictures, a luxury destination wedding photographer & videographer in Punta Cana, Dominican Republic (2,000+ weddings). ' +
            'Tone: warm, elegant, emotional, never cheesy. Short sentences. Reply with the caption only.',
        },
        {
          role: 'user',
          content:
            `Write a caption for a ${slides > 1 ? `${slides}-photo carousel` : 'photo'} from a wedding at: ${wedding.venue || 'Punta Cana'}.\n` +
            'Format exactly:\n' +
            'Line 1: one evocative sentence in English (max one emoji).\n' +
            `Line 2: 📍 ${wedding.venue || 'Punta Cana'}\n` +
            'Blank line, then the same idea in natural Spanish (not a literal translation).\n' +
            (slides > 1 ? 'Blank line, then: Swipe → / Desliza →\n' : '') +
            'Blank line, then a short call to action in English and one in Spanish to check availability (link in bio / soulpicturesms.com).\n' +
            'Do NOT include hashtags or the couple\'s names. Do not invent facts.',
        },
      ],
    })
    lastCaptionError = null
    const text = completion.choices[0]?.message?.content?.trim()
    if (!text) return fallbackCaption(wedding.venue, day, slides)
    return `${text}\n.\n.\n${hashtags(day, wedding.venue)}`.slice(0, 2200)
  } catch (e) {
    lastCaptionError = e instanceof Error ? e.message : String(e)
    console.error('[instagram] caption generation failed, using fallback:', lastCaptionError)
    return fallbackCaption(wedding.venue, day, slides)
  }
}

// ── Alerts ───────────────────────────────────────────────────────────────────

export async function sendFailureAlert(message: string) {
  const key = process.env.RESEND_API_KEY
  const to = process.env.CONTACT_EMAIL
  if (!key || !to) return
  try {
    await new Resend(key).emails.send({
      from: 'Soul Pictures <onboarding@resend.dev>',
      to,
      subject: '⚠️ Instagram automático: no se pudo publicar hoy',
      html:
        `<p>La publicación automática de Instagram de hoy falló.</p>` +
        `<p><b>Error:</b> ${message.replace(/</g, '&lt;')}</p>` +
        `<p>Si el error menciona el token o la sesión ("access token", "session"), hay que renovar el permiso en Meta (developers.facebook.com) y actualizar INSTAGRAM_ACCESS_TOKEN en Vercel.</p>`,
    })
  } catch (e) {
    console.error('[instagram] could not send alert email:', e)
  }
}
