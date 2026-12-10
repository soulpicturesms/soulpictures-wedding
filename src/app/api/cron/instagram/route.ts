import { NextRequest, NextResponse } from 'next/server'
import {
  buildCaption,
  drDay,
  jpegUrl,
  lastFeedPostAt,
  pickForDay,
  publishFeed,
  publishStory,
  reviewNewPhotos,
  sendFailureAlert,
} from '@/lib/instagram'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MIN_HOURS_BETWEEN_POSTS = 18

function isAuthorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret) return request.headers.get('authorization') === `Bearer ${secret}`
  // Without CRON_SECRET, accept Vercel's scheduler; the 18h guard below still caps posting at 1/day.
  return (request.headers.get('user-agent') || '').startsWith('vercel-cron')
}

/**
 * Daily Instagram autopost: 1 carousel post (up to 5 photos of one wedding) + 2 stories.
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
      rotation: pick.rotation,
      carousel: pick.carousel.map(p => jpegUrl(p, 'feed')),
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

    // Let the AI curate any new portfolio photos first (never blocks posting).
    try {
      console.log('[instagram] photo review', await reviewNewPhotos(25))
    } catch (e) {
      console.error('[instagram] photo review failed:', e instanceof Error ? e.message : e)
    }

    const pick = await pickForDay(day)
    const caption = await buildCaption(pick.wedding, day, pick.carousel.length)
    const postId = await publishFeed(pick.carousel.map(p => jpegUrl(p, 'feed')), caption)

    const storyIds: string[] = []
    const storyErrors: string[] = []
    for (const s of pick.stories) {
      try {
        storyIds.push(await publishStory(jpegUrl(s, 'story')))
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
