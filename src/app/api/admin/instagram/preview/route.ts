import { NextRequest, NextResponse } from 'next/server'
import { getIronSession } from 'iron-session'
import { cookies } from 'next/headers'
import { sessionOptions, SessionData } from '@/lib/session'
import { buildCaption, drDate, drDay, jpegUrl, lastCaptionError, lastFeedPostAt, pickForDays } from '@/lib/instagram'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Admin preview of the next days of automatic Instagram posts. */
export async function GET(request: NextRequest) {
  const session = await getIronSession<SessionData>(await cookies(), sessionOptions)
  if (!session.isLoggedIn) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const days = Math.min(Math.max(Number(request.nextUrl.searchParams.get('days')) || 4, 1), 7)
  let firstDay = drDay()

  let account: { connected: boolean; lastPostAt: string | null; error?: string }
  try {
    const last = await lastFeedPostAt()
    account = { connected: true, lastPostAt: last ? last.toISOString() : null }
    if (last && drDay(last) === firstDay) firstDay++ // today's post is already out
  } catch (e) {
    account = { connected: false, lastPostAt: null, error: e instanceof Error ? e.message : String(e) }
  }

  try {
    const picks = await pickForDays(firstDay, days)
    const items = await Promise.all(
      picks.map(async (pick, i) => ({
        date: drDate(firstDay + i),
        venue: pick.wedding.venue,
        carousel: pick.carousel.map(p => jpegUrl(p, 'feed')),
        stories: pick.stories.map(s => jpegUrl(s, 'story')),
        caption: pick.plan?.omitir ? '(Este día no se publica: lo apagaste en el Publicador.)' : pick.plan?.texto ? pick.plan.texto : pick.carousel.length ? await buildCaption(firstDay + i, pick.carousel.length, pick.wedding.venue) : '',
      })),
    )
    return NextResponse.json({
      account,
      aiCaptions: Boolean(process.env.OPENAI_API_KEY),
      aiError: lastCaptionError,
      schedule: '7:00–8:00 pm (Punta Cana)',
      remaining: picks[0].remaining + picks[0].carousel.length,
      items,
    })
  } catch (e) {
    return NextResponse.json({ account, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
