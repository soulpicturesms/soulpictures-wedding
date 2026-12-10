import { NextRequest, NextResponse } from 'next/server'
import { getIronSession } from 'iron-session'
import { cookies } from 'next/headers'
import { sessionOptions, SessionData } from '@/lib/session'
import { adminClient } from '@/lib/supabase/admin'
import { IG_EXCLUDE, IG_STAR, loadIgPrefs } from '@/lib/instagram'

export const dynamic = 'force-dynamic'

async function isAdmin() {
  const session = await getIronSession<SessionData>(await cookies(), sessionOptions)
  return session.isLoggedIn === true
}

/** Weddings with their photos and the Instagram ⭐ / ✕ marks. */
export async function GET() {
  if (!await isAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const [{ data, error }, prefs] = await Promise.all([
    adminClient().from('weddings').select('id, couple_name, venue, cover, photos').eq('visible', true).order('id'),
    loadIgPrefs(),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({
    weddings: data ?? [],
    excluded: [...prefs.excluded],
    starred: [...prefs.starred],
  })
}

/** Body: { url, mark: 'star' | 'exclude' | 'none' } — a photo is either ⭐, ✕ or unmarked. */
export async function POST(request: NextRequest) {
  if (!await isAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { url, mark } = await request.json()
  if (typeof url !== 'string' || !url || !['star', 'exclude', 'none'].includes(mark)) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  const db = adminClient()
  const { error: delError } = await db.from('section_photos').delete().eq('url', url).in('section', [IG_EXCLUDE, IG_STAR])
  if (delError) return NextResponse.json({ error: delError.message }, { status: 500 })
  if (mark !== 'none') {
    const { error } = await db.from('section_photos').insert({
      section: mark === 'star' ? IG_STAR : IG_EXCLUDE,
      url,
      filename: '',
      sort_order: 0,
    })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
