import { NextRequest, NextResponse } from 'next/server'
import {
  buildCaption,
  drDay,
  jpegUrl,
  lastFeedPostAt,
  pickForDays,
  publishFeed,
  publishStory,
  recordUsed,
  releaseUsed,
  reviewNewPhotos,
  sendFailureAlert,
  sendLowPhotosAlert,
} from '@/lib/instagram'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MIN_HOURS_BETWEEN_POSTS = 18
/** Below this many unposted photos, email a reminder to upload more. */
const LOW_PHOTOS = 14

function isAuthorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret) return request.headers.get('authorization') === `Bearer ${secret}`
  // Without CRON_SECRET, accept Vercel's scheduler; the 18h guard below still caps posting at 1/day.
  return (request.headers.get('user-agent') || '').startsWith('vercel-cron')
}

/**
 * Daily Instagram autopost: 1 feed post (single photo or carousel, never a repeated photo) + 2 stories.
 * Triggered by Vercel Cron (see vercel.json).
 * GET ?dry=1 shows what would be posted today without publishing anything.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const day = drDay()
  const offset = Math.min(Math.max(Math.trunc(Number(params.get('offset')) || 0), 0), 30)

  if (params.get('dry') === '1') {
    const pick = (await pickForDays(day, offset + 1))[offset]
    return NextResponse.json({
      dryRun: true,
      // Tells the Publicador panel that this site applies the edited days.
      conPlan: true,
      venue: pick.wedding.venue,
      remaining: pick.remaining,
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

    const [pick] = await pickForDays(day, 1)
    if (pick.plan?.omitir) return NextResponse.json({ skipped: true, reason: 'day turned off in the panel' })
    let postId: string | null = null
    if (pick.carousel.length) {
      const caption = pick.plan?.texto || await buildCaption(day, pick.carousel.length, pick.wedding.venue)
      // Saved before publishing: a photo can be skipped by a failure, but never posted twice.
      const usedIds = await recordUsed('feed', pick.wedding.id, pick.carousel)
      try {
        postId = await publishFeed(pick.carousel.map(p => jpegUrl(p, 'feed')), caption)
      } catch (e) {
        // Free the photos only if Instagram confirms that nothing new was published.
        const now = await lastFeedPostAt().catch(() => undefined)
        if (now !== undefined && now?.getTime() === last?.getTime()) await releaseUsed(usedIds)
        throw e
      }
    }
    if (pick.remaining <= LOW_PHOTOS && day % 3 === 0) await sendLowPhotosAlert(pick.remaining)

    const storyIds: string[] = []
    const storyErrors: string[] = []
    for (const s of pick.stories) {
      try {
        storyIds.push(await publishStory(jpegUrl(s, 'story')))
        await recordUsed('story', pick.storyWedding.id, [s])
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
