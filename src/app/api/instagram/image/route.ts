import { NextRequest } from 'next/server'
import sharp from 'sharp'
import { SITE_URL } from '@/lib/seo'

export const maxDuration = 30

const FEED_W = 1080
const STORY_W = 1080
const STORY_H = 1920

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
 * Serves a site photo as a JPEG that Instagram accepts.
 * feed:  1080px wide, aspect ratio clamped to Instagram's 4:5 … 1.91:1
 * story: 1080×1920, photo centered over a blurred copy of itself
 */
export async function GET(request: NextRequest) {
  const src = request.nextUrl.searchParams.get('src') || ''
  const format = request.nextUrl.searchParams.get('format') === 'story' ? 'story' : 'feed'
  const sourceUrl = resolveSource(src)
  if (!sourceUrl) return new Response('Invalid src', { status: 400 })

  const res = await fetch(sourceUrl)
  if (!res.ok) return new Response('Source not found', { status: 404 })
  const input = Buffer.from(await res.arrayBuffer())
  const base = sharp(input).rotate()
  const meta = await base.metadata()
  const w = meta.autoOrient?.width ?? meta.width ?? 1
  const h = meta.autoOrient?.height ?? meta.height ?? 1

  let output: Buffer
  if (format === 'feed') {
    const ratio = w / h
    const target = ratio < 0.8 ? 0.8 : ratio > 1.91 ? 1.91 : ratio
    output = await base
      .resize(FEED_W, Math.round(FEED_W / target), { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer()
  } else {
    const background = await sharp(input).rotate()
      .resize(STORY_W, STORY_H, { fit: 'cover' })
      .blur(40)
      .modulate({ brightness: 0.7 })
      .toBuffer()
    const foreground = await sharp(input).rotate()
      .resize(STORY_W, STORY_H, { fit: 'inside' })
      .toBuffer()
    output = await sharp(background)
      .composite([{ input: foreground, gravity: 'center' }])
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer()
  }

  return new Response(new Uint8Array(output), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=86400, s-maxage=604800',
    },
  })
}
