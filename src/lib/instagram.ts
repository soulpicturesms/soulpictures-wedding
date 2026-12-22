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
  /** AI score (1–10) and category per photo url */
  reviews: Map<string, { score: number; category: string }>
}

export type DailyPick = {
  wedding: Wedding
  /** Wedding the stories come from (normally the same one) */
  storyWedding: Wedding
  /** 1 photo = single post, 2+ = carousel, empty = no unposted photos left */
  carousel: string[]
  stories: string[]
  /** Photos that will still be unposted after this pick */
  remaining: number
  /** Edits made for this day in the Publicador panel */
  plan?: DayPlan
}

export type DayPlan = { texto: string; omitir: boolean; carrusel: string[]; historias: string[] }

/** One published photo: what never-repeat checks compare against. */
export type Used = { weddingId: string; url: string; day: number }
export type History = { feed: Used[]; stories: Used[] }

const CAROUSEL_SIZE = 4
/** One carousel every N days, single photos in between (makes the portfolio last longer). */
const CAROUSEL_EVERY_DAYS = 3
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

/** Publishing history, stored in section_photos (url = photo, filename = wedding id). */
const IG_POSTED = 'ig_posted'
const IG_STORY = 'ig_story'

/** Reads every row of some sections (Supabase returns at most 1000 rows per request). */
async function allRows(sections: string[]) {
  const rows: { id: number; section: string; url: string; filename: string; sort_order: number; created_at: string }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await adminClient()
      .from('section_photos')
      .select('id, section, url, filename, sort_order, created_at')
      .in('section', sections)
      .order('id')
      .range(from, from + 999)
    if (error) throw new Error(`Supabase: ${error.message}`)
    rows.push(...(data ?? []))
    if ((data ?? []).length < 1000) return rows
  }
}

async function loadHistory(): Promise<History> {
  const history: History = { feed: [], stories: [] }
  for (const r of await allRows([IG_POSTED, IG_STORY])) {
    const used = { weddingId: r.filename, url: r.url, day: drDay(new Date(r.created_at)) }
    ;(r.section === IG_POSTED ? history.feed : history.stories).push(used)
  }
  return history
}

/** Saves photos as used. Throws if it cannot, so nothing is published without a record. */
export async function recordUsed(kind: 'feed' | 'story', weddingId: string, urls: string[]): Promise<number[]> {
  const { data, error } = await adminClient()
    .from('section_photos')
    .insert(urls.map(url => ({ section: kind === 'feed' ? IG_POSTED : IG_STORY, url, filename: weddingId, sort_order: 0 })))
    .select('id')
  if (error) throw new Error(`Supabase: ${error.message}`)
  return (data ?? []).map(r => r.id)
}

/** Frees photos again when their post was certainly not published. */
export async function releaseUsed(ids: number[]) {
  const { error } = await adminClient().from('section_photos').delete().in('id', ids)
  if (error) console.error('[instagram] could not release photos:', error.message)
}

/** Same photo = same wedding + same original file name, even if it was uploaded again (new timestamp). */
function photoKey(weddingId: string, url: string) {
  return `${weddingId}/${(url.split('/').pop() ?? url).replace(/(-\d{13})?\.\w+$/, '').toLowerCase()}`
}

async function loadWeddings(): Promise<Wedding[]> {
  const [{ data, error }, { excluded, starred }, reviewRows] = await Promise.all([
    adminClient()
      .from('weddings')
      .select('id, couple_name, venue, year, cover, photos')
      .eq('visible', true)
      .order('id'),
    loadIgPrefs(),
    allRows([IG_REVIEWED]),
  ])
  if (error) throw new Error(`Supabase: ${error.message}`)
  const reviews = new Map(reviewRows.map(r => [r.url, { score: r.sort_order, category: r.filename }]))
  const weddings = (data ?? [])
    .map(w => {
      const photos = [...new Set<string>((w.photos ?? []).filter(Boolean))].filter(p => !excluded.has(p))
      const fav = photos.filter(p => starred.has(p))
      const covers = fav.length ? fav : w.cover && photos.includes(w.cover) ? [w.cover] : []
      return { ...w, photos, covers, reviews } as Wedding
    })
    .filter(w => w.photos.length > 0)
  if (!weddings.length) throw new Error('No visible weddings with photos')
  return weddings
}

/**
 * Picks the next post from photos that were never published in the feed.
 * - Wedding: the one with most unposted photos × days since it was last featured.
 * - First slide: a ⭐ photo, else the portfolio cover, else the best AI-scored one.
 * - One carousel every few days, single photos on the others.
 * - When no unposted photo is left, `carousel` is empty: nothing is ever repeated in the feed.
 * - Photos the user chose for another day (`reserved`) are left for that day.
 * Stories reuse a photo only once every photo has been a story.
 */
async function pickNext(day: number, weddings: Wedding[], history: History, reserved: Set<string>): Promise<DailyPick> {
  const posted = new Set(history.feed.map(u => photoKey(u.weddingId, u.url)))
  const postedUrls = new Set(history.feed.map(u => u.url))
  const fresh = weddings.map(w => {
    const seen = new Set<string>()
    return w.photos.filter(p => {
      const key = photoKey(w.id, p)
      if (posted.has(key) || postedUrls.has(p) || reserved.has(p) || seen.has(key)) return false
      seen.add(key)
      return true
    })
  })
  const total = fresh.reduce((sum, p) => sum + p.length, 0)

  const lastDay = (w: Wedding) => Math.max(day - 30, ...history.feed.filter(u => u.weddingId === w.id).map(u => u.day))
  const weight = (i: number) => fresh[i].length * Math.max(day - lastDay(weddings[i]), 0.5)
  const slot = weddings.reduce((best, _, i) => (weight(i) > weight(best) ? i : best), 0)
  const wedding = weddings[slot]
  const album = fresh[slot]

  const score = (w: Wedding, p: string) => {
    const r = w.reviews.get(p)
    return (w.covers.includes(p) ? 100 : 0) + (r && COVER_CATEGORIES.includes(r.category) ? 3 : 0) + (r?.score ?? 5)
  }
  let carousel: string[] = []
  if (album.length) {
    const lead = album.reduce((best, p) => (score(wedding, p) > score(wedding, best) ? p : best))
    const at = album.indexOf(lead)
    const size = day % CAROUSEL_EVERY_DAYS === 0 ? CAROUSEL_SIZE : 1
    // The other slides follow the first one in album order, so they tell the same moment.
    carousel = [...album.slice(at), ...album.slice(0, at)].slice(0, size)
  }

  const lastStory = new Map<string, number>()
  for (const u of history.stories) lastStory.set(photoKey(u.weddingId, u.url), u.day)
  const unseen = (w: Wedding) => w.photos.filter(p => !carousel.includes(p) && !lastStory.has(photoKey(w.id, p)))
  let storyWedding = wedding
  let storyPool = unseen(wedding)
  if (storyPool.length < STORIES_PER_DAY) {
    storyWedding = weddings.reduce((best, w) => (unseen(w).length > unseen(best).length ? w : best))
    storyPool = unseen(storyWedding)
  }
  if (storyPool.length < STORIES_PER_DAY) {
    const age = (p: string) => lastStory.get(photoKey(storyWedding.id, p)) ?? -Infinity
    storyWedding = wedding
    storyPool = wedding.photos.filter(p => !carousel.includes(p)).sort((x, y) => age(x) - age(y)).slice(0, STORIES_PER_DAY)
  }
  const vertical = new Map(await Promise.all(storyPool.map(async p => [p, await isVertical(p)] as const)))
  const storyRank = (p: string) => (vertical.get(p) ? 1000 : 0) + score(storyWedding, p)
  const stories = [...storyPool].sort((x, y) => storyRank(y) - storyRank(x)).slice(0, STORIES_PER_DAY)

  return { wedding, storyWedding, carousel, stories, remaining: total - carousel.length }
}

/** Days edited in the Publicador panel: section_photos rows (url = YYYY-MM-DD, filename = JSON). */
const IG_PLAN = 'ig_plan'

async function loadPlans(firstDay: number): Promise<Map<number, DayPlan>> {
  const plans = new Map<number, DayPlan>()
  const photos = (v: unknown) => (Array.isArray(v) ? v : []).filter((p): p is string => typeof p === 'string')
  for (const row of await allRows([IG_PLAN])) {
    const day = Math.floor(Date.parse(`${row.url}T12:00:00Z`) / 86400_000)
    if (!(day >= firstDay)) continue
    const p = JSON.parse(row.filename)
    plans.set(day, {
      texto: stripPlaceLines(String(p.texto ?? '')).slice(0, 2200), omitir: p.omitir === true,
      carrusel: photos(p.carrusel).slice(0, 10), historias: photos(p.historias).slice(0, 5),
    })
  }
  return plans
}

/**
 * The automatic pick with the edits of that day applied. Photos that were already posted,
 * marked ✕ or removed since then are dropped; if none is left, the automatic pick stands.
 */
function withPlan(pick: DailyPick, plan: DayPlan, weddings: Wedding[], history: History): DailyPick {
  if (plan.omitir) return { ...pick, plan }
  const home = (p: string) => weddings.find(w => w.photos.includes(p))
  const posted = new Set(history.feed.map(u => photoKey(u.weddingId, u.url)))
  const carousel = plan.carrusel.filter(p => { const w = home(p); return w && !posted.has(photoKey(w.id, p)) })
  if (!carousel.length) return pick
  const stories = plan.historias.filter(home)
  return {
    wedding: home(carousel[0])!, storyWedding: stories.length ? home(stories[0])! : pick.storyWedding,
    carousel, stories, remaining: pick.remaining + pick.carousel.length - carousel.length, plan,
  }
}

/** Picks for several consecutive days, as if each one were published before choosing the next. */
export async function pickForDays(firstDay: number, count: number): Promise<DailyPick[]> {
  const [weddings, history, plans] = await Promise.all([loadWeddings(), loadHistory(), loadPlans(firstDay)])
  const picks: DailyPick[] = []
  for (let day = firstDay; day < firstDay + count; day++) {
    const reserved = new Set([...plans].flatMap(([d, p]) => (d > day && !p.omitir ? p.carrusel : [])))
    const plan = plans.get(day)
    const auto = await pickNext(day, weddings, history, reserved)
    const pick = plan ? withPlan(auto, plan, weddings, history) : auto
    picks.push(pick)
    if (plan?.omitir) continue // nothing goes out that day
    history.feed.push(...pick.carousel.map(url => ({ weddingId: pick.wedding.id, url, day })))
    history.stories.push(...pick.stories.map(url => ({ weddingId: pick.storyWedding.id, url, day })))
  }
  return picks
}

/** Public JPEG URL Instagram can fetch (Instagram does not accept WebP). */
export function jpegUrl(src: string, format: 'feed' | 'story') {
  return `${SITE_URL}/api/instagram/image?v=${DESIGN_VERSION}&format=${format}&src=${encodeURIComponent(src)}`
}

// ── AI photo curation ────────────────────────────────────────────────────────
// Each photo is reviewed once by an OpenAI vision model. The result is stored as
// an `ig_reviewed` row (sort_order = score 1–10, filename = category). Photos the AI
// rejects get an ✕ (ig_exclude) and the best photos of each wedding get a ⭐ (ig_star),
// unless the wedding was already starred. Manual marks in the admin always win.

export const IG_REVIEWED = 'ig_reviewed'
const IG_AUTOSTAR = 'ig_autostar' // url = wedding id: AI stars already assigned for that wedding

const COVER_CATEGORIES = ['couple', 'bride', 'ceremony', 'venue', 'first_dance']

type Review = { score: number; category: string; exclude: boolean }

async function reviewPhoto(openai: OpenAI, url: string): Promise<Review> {
  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    max_tokens: 120,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'You curate the Instagram feed of a luxury destination wedding photographer in Punta Cana. ' +
          'Judge each photo for that feed. Reply with JSON only: ' +
          '{"score": 1-10, "category": one of "couple","bride","groom","ceremony","venue","details","getting_ready","first_dance","party","guests","group","other", "exclude": true|false}. ' +
          'score = how strong and elegant this photo is as an Instagram post for attracting new couples (10 = stunning romantic couple shot or breathtaking venue). ' +
          'exclude = true if it should never be posted: shirtless or undressed people, drunk or messy party moments, unflattering expressions, ' +
          'photos focused on guests rather than the couple, blurry or poorly composed shots.',
      },
      { role: 'user', content: [{ type: 'image_url', image_url: { url, detail: 'low' } }] },
    ],
  })
  const raw = JSON.parse(completion.choices[0]?.message?.content || '{}')
  const score = Math.min(10, Math.max(1, Math.round(Number(raw.score) || 5)))
  return { score, category: String(raw.category || 'other').slice(0, 40), exclude: raw.exclude === true }
}

/**
 * Reviews photos not yet seen by the AI (at most `maxPhotos` per call) and assigns ⭐/✕.
 * Safe to call repeatedly: already-reviewed photos are skipped.
 */
export async function reviewNewPhotos(maxPhotos = 30) {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured')
  const db = adminClient()
  const [{ data: weddings, error: wErr }, { data: rows, error: rErr }] = await Promise.all([
    db.from('weddings').select('id, photos').eq('visible', true).order('id'),
    db.from('section_photos').select('section, url, filename, sort_order').in('section', [IG_REVIEWED, IG_STAR, IG_EXCLUDE, IG_AUTOSTAR]),
  ])
  if (wErr) throw new Error(`Supabase: ${wErr.message}`)
  if (rErr) throw new Error(`Supabase: ${rErr.message}`)

  const reviews = new Map<string, Review>()
  const starred = new Set<string>()
  const excluded = new Set<string>()
  const autostarred = new Set<string>()
  for (const r of rows ?? []) {
    if (r.section === IG_REVIEWED) reviews.set(r.url, { score: r.sort_order, category: r.filename, exclude: false })
    else if (r.section === IG_STAR) starred.add(r.url)
    else if (r.section === IG_EXCLUDE) excluded.add(r.url)
    else autostarred.add(r.url)
  }

  const allPhotos = [...new Set((weddings ?? []).flatMap(w => (w.photos ?? []) as string[]).filter(Boolean))]
  const todo = allPhotos.filter(p => !reviews.has(p))
  const batch = todo.slice(0, maxPhotos)
  const openai = new OpenAI({ apiKey })
  let newlyExcluded = 0
  const errors: string[] = []

  for (let i = 0; i < batch.length; i += 5) {
    await Promise.all(batch.slice(i, i + 5).map(async url => {
      try {
        const r = await reviewPhoto(openai, absolute(url))
        const inserts: { section: string; url: string; filename: string; sort_order: number }[] = [
          { section: IG_REVIEWED, url, filename: r.category, sort_order: r.score },
        ]
        if (r.exclude && !starred.has(url) && !excluded.has(url)) {
          inserts.push({ section: IG_EXCLUDE, url, filename: '', sort_order: 0 })
          excluded.add(url)
          newlyExcluded++
        }
        const { error } = await db.from('section_photos').insert(inserts)
        if (error) throw new Error(error.message)
        reviews.set(url, r)
      } catch (e) {
        errors.push(`${url.split('/').pop()}: ${e instanceof Error ? e.message : e}`)
      }
    }))
  }

  // ⭐ the best photos of each fully reviewed wedding that has no stars yet.
  let newlyStarred = 0
  for (const w of weddings ?? []) {
    const photos = ((w.photos ?? []) as string[]).filter(Boolean)
    if (!photos.length || autostarred.has(w.id) || photos.some(p => starred.has(p))) continue
    if (!photos.every(p => reviews.has(p))) continue
    const candidates = photos
      .filter(p => !excluded.has(p))
      .map(p => ({ p, ...reviews.get(p)! }))
      .sort((a, b) => b.score - a.score)
    const covers = candidates.filter(c => COVER_CATEGORIES.includes(c.category) && c.score >= 7).slice(0, 3)
    const picks = (covers.length ? covers : candidates.slice(0, 1)).map(c => c.p)
    const inserts = [
      ...picks.map(url => ({ section: IG_STAR, url, filename: '', sort_order: 0 })),
      { section: IG_AUTOSTAR, url: w.id, filename: '', sort_order: 0 },
    ]
    const { error } = await db.from('section_photos').insert(inserts)
    if (error) errors.push(`stars ${w.id}: ${error.message}`)
    else newlyStarred += picks.length
  }

  if (errors.length) console.error('[instagram] review errors:', errors.slice(0, 5))
  return {
    reviewed: batch.length - errors.length,
    excluded: newlyExcluded,
    starred: newlyStarred,
    remaining: todo.length - batch.length,
    errors: errors.length,
  }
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

function hashtags(day: number, venue = '') {
  const picked: string[] = []
  for (let k = 0; picked.length < 10 && k < TAG_POOL.length; k++) {
    picked.push(TAG_POOL[(day * 7 + k * 3) % TAG_POOL.length])
  }
  // The venue goes in the hashtags only, never in the text.
  const venueTag = venue ? '#' + venue.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '') : ''
  return [...new Set([...CORE_TAGS, ...(venueTag.length > 3 ? [venueTag] : []), ...picked])].join(' ')
}

/** Removes any 📍 location line from a caption (hotel names are often wrong). */
export function stripPlaceLines(text: string) {
  return text.split('\n').filter(l => !l.trim().startsWith('📍')).join('\n').replace(/\n{3,}/g, '\n\n')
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

function fallbackCaption(day: number, slides: number, venue: string) {
  const pick = <T,>(arr: T[], salt = 0) => arr[(((day + salt) % arr.length) + arr.length) % arr.length]
  const [en, es] = pick(FALLBACKS)
  const [ctaEn, ctaEs] = pick(CTAS, 1)
  const swipe = slides > 1 ? '\n\nSwipe → / Desliza →' : ''
  return `${en}\n\n${es}${swipe}\n\n${ctaEn}\n${ctaEs}\n.\n.\n${hashtags(day, venue)}`
}

export async function buildCaption(day: number, slides = 1, venue = ''): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) return fallbackCaption(day, slides, venue)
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
            `Write a caption for a ${slides > 1 ? `${slides}-photo carousel` : 'photo'} from a destination wedding.\n` +
            'Format exactly:\n' +
            'Line 1: one evocative sentence in English (max one emoji).\n' +
            'Blank line, then the same idea in natural Spanish (not a literal translation).\n' +
            (slides > 1 ? 'Blank line, then: Swipe → / Desliza →\n' : '') +
            'Blank line, then a short call to action in English and one in Spanish to check availability (link in bio / soulpicturesms.com).\n' +
            'Do NOT include hashtags, the couple\'s names, or any hotel, resort, venue or place name (no 📍 line). Do not invent facts.',
        },
      ],
    })
    lastCaptionError = null
    const text = completion.choices[0]?.message?.content?.trim()
    if (!text) return fallbackCaption(day, slides, venue)
    return `${stripPlaceLines(text)}\n.\n.\n${hashtags(day, venue)}`.slice(0, 2200)
  } catch (e) {
    lastCaptionError = e instanceof Error ? e.message : String(e)
    console.error('[instagram] caption generation failed, using fallback:', lastCaptionError)
    return fallbackCaption(day, slides, venue)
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

/** Email asking for new portfolio photos before the unposted ones run out. */
export async function sendLowPhotosAlert(remaining: number) {
  const key = process.env.RESEND_API_KEY
  const to = process.env.CONTACT_EMAIL
  if (!key || !to) return
  try {
    await new Resend(key).emails.send({
      from: 'Soul Pictures <onboarding@resend.dev>',
      to,
      subject: remaining ? `📷 Instagram: quedan ${remaining} fotos sin publicar` : '📷 Instagram: no quedan fotos nuevas para publicar',
      html:
        (remaining
          ? `<p>Quedan <b>${remaining} fotos</b> sin publicar en Instagram.</p>`
          : '<p>Ya se publicaron todas las fotos, y el sistema nunca repite. Hasta que subas fotos nuevas solo saldrán historias.</p>') +
        '<p>Sube fotos nuevas en el panel de administración, sección Bodas, y se publicarán solas.</p>',
    })
  } catch (e) {
    console.error('[instagram] could not send low photos email:', e)
  }
}
