import { NextRequest, NextResponse } from 'next/server'
import {
  buildCaption,
  jpegUrl,
  lastFeedPostAt,
  pickForDay,
  publishImage,
  sendFailureAlert,
} from '@/lib/instagram'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MIN_HOURS_BETWEEN_POSTS = 18

/** Day number in Dominican Republic time (UTC-4, no DST). */
function drDay(date = new Date()) {
  return Math.floor((date.getTime() - 4 * 3600_000) / 86400_000)
}

function isAuthorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret) return request.headers.get('authorization') === `Bearer ${secret}`
  // Without CRON_SECRET, accept Vercel's scheduler; the 18h guard below still caps posting at 1/day.
  return (request.headers.get('user-agent') || '').startsWith('vercel-cron')
}

/**
 * Daily Instagram autopost: 1 feed post + up to 2 stories from the portfolio.
 * Triggered by Vercel Cron (see vercel.json).
 * GET ?dry=1 shows what would be posted today without publishing anything.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const day = drDay()
  const offset = Number(params.get('offset') || 0) || 0

  if (params.get('dry') === '1') {
    const pick = await pickForDay(day + offset)
    return NextResponse.json({
      dryRun: true,
      venue: pick.wedding.venue,
      rotation: `${pick.index + 1}/${pick.total}`,
      post: jpegUrl(pick.post, 'feed'),
      stories: pick.stories.map(s => jpegUrl(s, 'story')),
    })
  }

  if (!isAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const last = await lastFeedPostAt()
    const hoursSince = last ? (Date.now() - last.getTime()) / 3600_000 : Infinity
    if (hoursSince < MIN_HOURS_BETWEEN_POSTS && params.get('force') !== '1') {
      return NextResponse.json({ skipped: true, reason: `last post ${hoursSince.toFixed(1)}h ago` })
    }

    const pick = await pickForDay(day)
    const caption = await buildCaption(pick.wedding, day)
    const postId = await publishImage(jpegUrl(pick.post, 'feed'), { caption })

    const storyIds: string[] = []
    const storyErrors: string[] = []
    for (const s of pick.stories) {
      try {
        storyIds.push(await publishImage(jpegUrl(s, 'story'), { story: true }))
      } catch (e) {
        storyErrors.push(e instanceof Error ? e.message : String(e))
      }
    }
    if (storyErrors.length) console.error('[instagram] story errors:', storyErrors)

    console.log('[instagram] published', { postId, storyIds, venue: pick.wedding.venue })
    return NextResponse.json({ ok: true, postId, storyIds, storyErrors })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.error('[instagram] autopost failed:', message)
    await sendFailureAlert(message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
