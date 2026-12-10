// Reads for /leaderboard. Read-only, like Insights: the whole board is
// recomputed from the event log on each load and nothing is stored.
//
// Unlike Insights (a 60-day window) this reads the log from the start: "All
// time" needs it, and a track only counts as shipped the FIRST time it reaches
// Ready or Live, which a window could not tell from a reopen.

import type { createClient } from '@/lib/supabase/server'
import { paged } from '@/lib/dashboard/load'
import { profileName, type Profile } from '@/lib/types'
import {
  buildRows, computeFacts, coverage, inFlightByEditor, periodInfo, shippedCardIds,
  type LbCoverage, type LbEvent, type LbPeriod, type LbProject, type LbRow, type LbTrack, type PeriodInfo,
} from './leaderboard'

type SupabaseClient = Awaited<ReturnType<typeof createClient>>

export interface LeaderboardData {
  rows: LbRow[]
  /** What this period's counts estimate or leave out. */
  coverage: LbCoverage
  period: PeriodInfo
  /** Eastern date of the first logged event: where "All time" starts. */
  since: string | null
  /** Set when the event log could not be read; the board is empty then. */
  error: string | null
}

// Who is left off the board: anyone whose CRM access has been turned off
// (profiles.can_edit = false), so a teammate who leaves drops out when they are
// deactivated, with no code change.
function hiddenIds(profiles: Profile[]): Set<string> {
  return new Set(profiles.filter(p => !p.can_edit).map(p => p.id))
}

const NO_COVERAGE: LbCoverage = { estimated: 0, unassigned: 0, formerAccounts: 0 }

// Ids travel in the query string, so keep each request's list short.
const ID_CHUNK = 60

async function creativeCounts(supabase: SupabaseClient, projectIds: string[]): Promise<Map<string, number> | null> {
  const counts = new Map<string, number>()
  const chunks: string[][] = []
  for (let i = 0; i < projectIds.length; i += ID_CHUNK) chunks.push(projectIds.slice(i, i + ID_CHUNK))
  const results = await Promise.all(chunks.map(ids =>
    paged<{ project_id: string }>((from, to) =>
      supabase.from('creative_assets')
        .select('project_id')
        .in('project_id', ids)
        .eq('is_hidden', false)
        .order('id')
        .range(from, to))))
  for (const { rows, error } of results) {
    if (error) {
      // The count is a nice-to-have; drop the column rather than the page.
      console.error('[leaderboard] creative count failed:', error.message)
      return null
    }
    for (const r of rows) counts.set(r.project_id, (counts.get(r.project_id) ?? 0) + 1)
  }
  return counts
}

export async function loadLeaderboard(
  supabase: SupabaseClient,
  profiles: Profile[],
  opts: { period: LbPeriod; track: LbTrack; today: string },
): Promise<LeaderboardData> {
  const period = periodInfo(opts.period, opts.today)

  const [eventsRes, projectsRes] = await Promise.all([
    paged<LbEvent>((from, to) =>
      supabase.from('pipeline_events')
        .select('event_type, card_id, track, from_stage, to_stage, actor_label, payload, created_at')
        .eq('card_kind', 'production')
        .in('event_type', ['stage_changed', 'assigned', 'sent_to_client'])
        .order('created_at')
        .order('id')
        .range(from, to)),
    paged<LbProject>((from, to) =>
      supabase.from('projects')
        .select('id, lp_editor_id, creative_editor_id, lp_stage, creatives_stage, is_complete, due_date, lp_url')
        .order('id')
        .range(from, to)),
  ])

  if (eventsRes.error) {
    console.error('[leaderboard] event read failed:', eventsRes.error.message)
    return { rows: [], coverage: NO_COVERAGE, period, since: null, error: eventsRes.error.message }
  }

  const facts = computeFacts(eventsRes.rows, projectsRes.rows, opts.today)
  const names = new Map(profiles.map(p => [p.id, profileName(p)]))
  const hidden = hiddenIds(profiles)
  const assetCounts = opts.track === 'creative'
    ? await creativeCounts(supabase, shippedCardIds(facts, 'creative', period.range))
    : null

  const rows = buildRows({
    facts,
    track: opts.track,
    range: period.range,
    previous: period.previous,
    names,
    assetCounts,
    hidden,
    inFlight: inFlightByEditor(projectsRes.rows, opts.track),
  })

  return {
    rows,
    coverage: coverage(facts, opts.track, period.range, names, hidden),
    period,
    since: facts.firstEventDay,
    error: null,
  }
}
