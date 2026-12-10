import OpenAI from 'openai'
import { Resend } from 'resend'
import { adminClient } from '@/lib/supabase/admin'
import { SITE_URL } from '@/lib/seo'

const GRAPH = 'https://graph.facebook.com/v27.0'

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
  for (let i = 0; i < 20; i++) {
    const r = await graph<{ status_code: string }>(creationId, 'GET', { fields: 'status_code' })
    if (r.status_code === 'FINISHED') return
    if (r.status_code === 'ERROR' || r.status_code === 'EXPIRED') {
      throw new Error(`Media container ${creationId} failed: ${r.status_code}`)
    }
    await new Promise(res => setTimeout(res, 2000))
  }
  throw new Error(`Media container ${creationId} not ready after 40s`)
}

/** Publish one image (feed post or story). Returns the published media id. */
export async function publishImage(imageUrl: string, opts: { story?: boolean; caption?: string }) {
  const params: Record<string, string> = { image_url: imageUrl }
  if (opts.story) params.media_type = 'STORIES'
  if (opts.caption) params.caption = opts.caption
  const { id: creationId } = await graph<{ id: string }>(`${IG_USER_ID}/media`, 'POST', params)
  await waitUntilReady(creationId)
  const { id } = await graph<{ id: string }>(`${IG_USER_ID}/media_publish`, 'POST', { creation_id: creationId })
  return id
}

/** Day number in Dominican Republic time (UTC-4, no DST). */
export function drDay(date = new Date()) {
  return Math.floor((date.getTime() - 4 * 3600_000) / 86400_000)
}

/** Calendar date (YYYY-MM-DD) for a DR day number. */
export function drDate(day: number) {
  return new Date(day * 86400_000).toISOString().slice(0, 10)
}

// ── Photo selection ──────────────────────────────────────────────────────────

export type Wedding = { id: string; couple_name: string; venue: string; year: string; photos: string[] }

export type DailyPick = {
  wedding: Wedding
  post: string
  stories: string[]
  index: number
  total: number
}

/**
 * Deterministic daily rotation, no database bookkeeping needed:
 * photos are interleaved across weddings (1st photo of each wedding, then the 2nd, …)
 * so consecutive days show different weddings. Stories use other photos of the same wedding.
 */
export async function pickForDay(day: number): Promise<DailyPick> {
  const { data, error } = await adminClient()
    .from('weddings')
    .select('id, couple_name, venue, year, photos')
    .eq('visible', true)
    .order('id')
  if (error) throw new Error(`Supabase: ${error.message}`)

  const weddings = (data ?? [])
    .map(w => ({ ...w, photos: (w.photos ?? []).filter(Boolean) }) as Wedding)
    .filter(w => w.photos.length > 0)
  if (!weddings.length) throw new Error('No visible weddings with photos')

  const queue: { w: Wedding; i: number }[] = []
  const maxLen = Math.max(...weddings.map(w => w.photos.length))
  for (let i = 0; i < maxLen; i++) {
    for (const w of weddings) if (i < w.photos.length) queue.push({ w, i })
  }

  const index = ((day % queue.length) + queue.length) % queue.length
  const { w, i } = queue[index]
  const n = w.photos.length
  const stories: string[] = []
  for (const offset of [Math.ceil(n / 3), Math.ceil((2 * n) / 3)]) {
    const p = w.photos[(i + offset) % n]
    if (p !== w.photos[i] && !stories.includes(p)) stories.push(p)
  }
  return { wedding: w, post: w.photos[i], stories, index, total: queue.length }
}

/** Public JPEG URL Instagram can fetch (Instagram does not accept WebP). */
export function jpegUrl(src: string, format: 'feed' | 'story') {
  return `${SITE_URL}/api/instagram/image?format=${format}&src=${encodeURIComponent(src)}`
}

// ── Captions ─────────────────────────────────────────────────────────────────

const HASHTAGS =
  '#puntacanawedding #puntacanaweddingphotographer #destinationwedding #dominicanrepublicwedding ' +
  '#capcana #bavaro #beachwedding #caribbeanwedding #weddingphotographer #bodaenlaplaya #bodapuntacana #soulpictures'

const FALLBACKS: [string, string][] = [
  ['Some moments only happen once. We are there to keep them forever.', 'Hay momentos que pasan una sola vez. Nosotros estamos para guardarlos para siempre.'],
  ['Barefoot in the sand, the Caribbean as your witness.', 'Descalzos en la arena, con el Caribe como testigo.'],
  ['Real emotions, real light, real love.', 'Emociones reales, luz real, amor real.'],
  ['Your story, told through light in Punta Cana.', 'Tu historia, contada con luz en Punta Cana.'],
  ['The little details make the biggest memories.', 'Los pequeños detalles hacen los recuerdos más grandes.'],
]

function fallbackCaption(venue: string, day: number) {
  const [en, es] = FALLBACKS[((day % FALLBACKS.length) + FALLBACKS.length) % FALLBACKS.length]
  const where = venue ? ` 📍 ${venue}` : ' 📍 Punta Cana, Dominican Republic'
  return `${en}${where}\n\n${es}\n\n` +
    `📸 Wedding photo & video in Punta Cana — 2,000+ weddings.\n` +
    `Fotografía y video de bodas en Punta Cana — más de 2.000 bodas.\n` +
    `🔗 soulpicturesms.com\n\n${HASHTAGS}`
}

export async function buildCaption(wedding: Wedding, day: number): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) return fallbackCaption(wedding.venue, day)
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
            'Tone: warm, elegant, emotional, never cheesy. Reply with the caption only.',
        },
        {
          role: 'user',
          content:
            `Write a caption for a wedding photo taken at: ${wedding.venue || 'Punta Cana'}.\n` +
            'Format:\n' +
            '1) 1–2 short sentences in English (one emoji max) + a line with 📍 and the venue.\n' +
            '2) The same idea in natural Spanish (not a literal translation).\n' +
            '3) A short call to action in English and Spanish to book / check availability at soulpicturesms.com (link in bio).\n' +
            'Do NOT include hashtags or the couple\'s names. Do not invent facts.',
        },
      ],
    })
    const text = completion.choices[0]?.message?.content?.trim()
    if (!text) return fallbackCaption(wedding.venue, day)
    return `${text}\n\n${HASHTAGS}`.slice(0, 2200)
  } catch (e) {
    console.error('[instagram] caption generation failed, using fallback:', e)
    return fallbackCaption(wedding.venue, day)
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
