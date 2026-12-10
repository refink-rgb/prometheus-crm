import { notFound } from 'next/navigation'
import { createClient, getCachedUser } from '@/lib/supabase/server'
import { canViewLeaderboard } from '@/lib/permissions'
import { getCachedProfiles } from '@/lib/profiles'
import { easternToday } from '@/lib/eastern'
import { LB_PERIODS, type LbPeriod, type LbTrack } from '@/lib/leaderboard'
import { loadLeaderboard } from '@/lib/leaderboard-load'
import LeaderboardView from '@/components/leaderboard/LeaderboardView'

// Who shipped what, how fast, and how cleanly: one board per track, because a
// landing page and a set of creatives are not the same size of job.
//
// Everything on it is read from pipeline_events (lib/leaderboard.ts); the page
// stores nothing and needs no migration.

export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; track?: string }>
}) {
  const user = await getCachedUser()
  // notFound, not a redirect: same as /codes, a 404 does not confirm the page exists.
  if (!canViewLeaderboard(user?.email)) notFound()

  const [supabase, profiles, params] = await Promise.all([createClient(), getCachedProfiles(), searchParams])
  const me = profiles.find(p => p.email === user?.email?.toLowerCase()) ?? null

  const period: LbPeriod = LB_PERIODS.includes(params.period as LbPeriod) ? (params.period as LbPeriod) : 'month'
  // Open on the viewer's own board when they only work one track.
  const track: LbTrack = params.track === 'lp' || params.track === 'creative'
    ? params.track
    : me?.is_creative_editor && !me.is_lp_editor ? 'creative' : 'lp'

  const data = await loadLeaderboard(supabase, profiles, { period, track, today: easternToday() })

  const viewerOnTrack = !!me && (track === 'lp' ? me.is_lp_editor : me.is_creative_editor)

  return <LeaderboardView data={data} period={period} track={track} viewerId={me?.id ?? null} viewerOnTrack={viewerOnTrack} />
}
