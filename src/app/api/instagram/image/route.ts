import { NextRequest } from 'next/server'
import sharp from 'sharp'
import { SITE_URL } from '@/lib/seo'
import { STORY_OVERLAY_PNG_BASE64 } from '@/lib/instagram-overlay'

export const maxDuration = 30

/** Brand "gallery print" background. */
const CREAM = { r: 246, g: 241, b: 234, alpha: 1 }

// Feed: 4:5 portrait canvas, photo framed with an even margin.
const FEED = { w: 1080, h: 1350, margin: 48 }
// Story: 9:16 canvas; photo area between the branding at the top and bottom.
const STORY = { w: 1080, h: 1920, areaTop: 340, areaBottom: 1580, side: 72 }

/** Only our own photos may be converted (no open image proxy). */
function resolveSource(src: string): string | null {
  if (src.startsWith('/images/')) return `${SITE_URL}${src}`
  try {
    const url = new URL(src)
    const supabase = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://invalid.local')
    if (url.protocol === 'https:' && url.host === supabase.host && url.pathname.startsWith('/storage/v1/object/public/')) {
      return url.toString()
    }
  } catch {}
  return null
}

/**
 * Vertical photos are shown whole; horizontal photos get a gentle smart crop
 * (to `landscapeRatio`) so they fill more of the frame.
 */
async function framed(
  input: Buffer, canvasW: number, canvasH: number, boxW: number, boxH: number, centerY: number, landscapeRatio: number,
) {
  const meta = await sharp(input).rotate().metadata()
  const w = meta.autoOrient?.width ?? meta.width ?? 1
  const h = meta.autoOrient?.height ?? meta.height ?? 1
  const img = sharp(input).rotate()
  const resized = w > h
    ? img.resize(Math.min(boxW, Math.round(boxH * landscapeRatio)), Math.round(Math.min(boxW, boxH * landscapeRatio) / landscapeRatio), { fit: 'cover', position: 'attention' })
    : img.resize(boxW, boxH, { fit: 'inside' })
  const photo = await resized.toBuffer({ resolveWithObject: true })
  const left = Math.round((canvasW - photo.info.width) / 2)
  const top = Math.round(centerY - photo.info.height / 2)
  return { photo: photo.data, left, top }
}

/**
 * Serves a site photo as an Instagram-ready JPEG in the Soul Pictures editorial style.
 * feed:  1080×1350 cream canvas, photo centered with an even margin (horizontal photos smart-cropped to 4:3)
 * story: 1080×1920 cream canvas, photo centered between the Soul Pictures branding (horizontal photos smart-cropped to square)
 */
export async function GET(request: NextRequest) {
  const src = request.nextUrl.searchParams.get('src') || ''
  const format = request.nextUrl.searchParams.get('format') === 'story' ? 'story' : 'feed'
  const sourceUrl = resolveSource(src)
  if (!sourceUrl) return new Response('Invalid src', { status: 400 })

  const res = await fetch(sourceUrl)
  if (!res.ok) return new Response('Source not found', { status: 404 })
  const input = Buffer.from(await res.arrayBuffer())

  let output: Buffer
  if (format === 'feed') {
    const { photo, left, top } = await framed(
      input, FEED.w, FEED.h, FEED.w - 2 * FEED.margin, FEED.h - 2 * FEED.margin, FEED.h / 2, 4 / 3,
    )
    output = await sharp({ create: { width: FEED.w, height: FEED.h, channels: 4, background: CREAM } })
      .composite([{ input: photo, left, top }])
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer()
  } else {
    const areaH = STORY.areaBottom - STORY.areaTop
    const { photo, left, top } = await framed(
      input, STORY.w, STORY.h, STORY.w - 2 * STORY.side, areaH, STORY.areaTop + areaH / 2, 1,
    )
    output = await sharp({ create: { width: STORY.w, height: STORY.h, channels: 4, background: CREAM } })
      .composite([
        { input: photo, left, top },
        { input: Buffer.from(STORY_OVERLAY_PNG_BASE64, 'base64'), left: 0, top: 0 },
      ])
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer()
  }

  return new Response(new Uint8Array(output), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=86400, s-maxage=604800',
    },
  })
}
