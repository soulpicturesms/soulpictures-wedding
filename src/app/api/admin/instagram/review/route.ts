import { NextResponse } from 'next/server'
import { getIronSession } from 'iron-session'
import { cookies } from 'next/headers'
import { sessionOptions, SessionData } from '@/lib/session'
import { reviewNewPhotos } from '@/lib/instagram'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Admin: let the AI review portfolio photos it has not seen yet and assign ⭐ / ✕. */
export async function POST() {
  const session = await getIronSession<SessionData>(await cookies(), sessionOptions)
  if (!session.isLoggedIn) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    return NextResponse.json(await reviewNewPhotos(200))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
