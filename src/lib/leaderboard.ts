// Team leaderboard: who shipped what, how fast, and how cleanly.
//
// Pure functions over the pipeline event log, the same source the Insights
// charts read (lib/insights.ts). Nothing here touches the database, so the
// whole thing runs in a unit test (leaderboard.test.ts).
//
// Two decisions that differ from Insights, both because a leaderboard hands
// out credit by name:
//   * Credit goes to whoever was assigned WHEN the work happened, replayed
//     from `assigned` events, not to the track's current editor. If a page is
//     built by one person and revised by another, each gets their part.
//   * Durations skip weekends, so work handed over on a Friday is not three
//     days slower than work handed over on a Monday.

import { easternDateOf } from './eastern'

export type LbTrack = 'lp' | 'creative'

export interface LbEvent {
  event_type: string
  card_id: string
  track: LbTrack | null
  from_stage: string | null
  to_stage: string | null
  actor_label: string
  payload: Record<string, unknown> | null
  created_at: string
}

export interface LbProject {
  id: string
  lp_editor_id: string | null
  creative_editor_id: string | null
}

/** Stages where the work has left the editor's desk. 'done' is the pre-August
 *  name for 'live' and still appears in old events. */
const HANDED_OFF = new Set(['internal_review', 'client_review', 'ready', 'live', 'done'])
/** Finished and approved. Launch timing ('live') is the strategist's call, so
 *  the editor's credit lands at whichever of these comes first. */
const SHIPPED = new Set(['ready', 'live', 'done'])

/** A card dragged across the board passes through In Progress for a few
 *  seconds. Stays shorter than this are board moves, not work. */
export const MIN_WORK_MS = 5 * 60_000
/** Medians and rates need this many samples before they are ranked. */
export const MIN_SAMPLE = 3

const DAY_MS = 86_400_000

/** Elapsed time with Saturdays and Sundays (UTC) left out. Work done entirely
 *  inside a weekend counts at face value rather than as zero. */
export function workingMs(startMs: number, endMs: number): number {
  if (endMs <= startMs) return 0
  let total = 0
  for (let day = Math.floor(startMs / DAY_MS) * DAY_MS; day < endMs; day += DAY_MS) {
    const dow = new Date(day).getUTCDay()
    if (dow === 0 || dow === 6) continue
    total += Math.min(endMs, day + DAY_MS) - Math.max(startMs, day)
  }
  return total > 0 ? total : endMs - startMs
}

// --- Facts: every creditable thing in the log, independent of any period -----

interface Credit {
  editorId: string
  /** Eastern calendar date the credit lands on. */
  day: string
  cardId: string
}
export interface ShipCredit extends Credit {
  /** The track was seen entering Client Review before it shipped. */
  clientReviewed: boolean
  /** Times the client sent it back before it shipped. */
  clientRounds: number
}
export interface WorkCredit extends Credit { ms: number }
export interface InternalCredit extends Credit { changeRequests: number }

export interface TrackFacts {
  ships: ShipCredit[]
  builds: WorkCredit[]
  revisions: WorkCredit[]
  /** LP only: one per page sent to the client through the internal review flow. */
  internal: InternalCredit[]
}

export interface LeaderboardFacts {
  lp: TrackFacts
  creative: TrackFacts
  /** Eastern date of the oldest event read, or null when the log is empty. */
  firstEventDay: string | null
}

const emptyTrack = (): TrackFacts => ({ ships: [], builds: [], revisions: [], internal: [] })

export function computeFacts(eventsIn: LbEvent[], projects: LbProject[]): LeaderboardFacts {
  const events = [...eventsIn].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const facts: LeaderboardFacts = {
    lp: emptyTrack(),
    creative: emptyTrack(),
    firstEventDay: events.length ? easternDateOf(events[0].created_at) : null,
  }
  const projectById = new Map(projects.map(p => [p.id, p]))

  // Who held each track over time.
  const assignments = new Map<string, Array<{ at: number; assignee: string | null; previous: string | null }>>()
  const stageEvents = new Map<string, LbEvent[]>()
  for (const e of events) {
    if (!e.track) continue
    const key = `${e.card_id}:${e.track}`
    if (e.event_type === 'assigned') {
      const id = (v: unknown) => (typeof v === 'string' && v ? v : null)
      const list = assignments.get(key) ?? []
      list.push({ at: Date.parse(e.created_at), assignee: id(e.payload?.assignee_id), previous: id(e.payload?.previous_assignee_id) })
      assignments.set(key, list)
    } else if (e.event_type === 'stage_changed') {
      const list = stageEvents.get(key) ?? []
      list.push(e)
      stageEvents.set(key, list)
    }
  }

  const editorAt = (cardId: string, track: LbTrack, atMs: number): string | null => {
    const list = assignments.get(`${cardId}:${track}`)
    if (list) {
      let held: (typeof list)[number] | undefined
      for (const a of list) {
        if (a.at > atMs) break
        held = a
      }
      if (held?.assignee) return held.assignee
      // Before the first logged change: whoever that change took it from.
      if (!held && list[0].previous) return list[0].previous
    }
    // No assignment history (set when the card was created), or it sat
    // unassigned at the time: fall back to the current editor, as Insights does.
    const p = projectById.get(cardId)
    return p ? (track === 'lp' ? p.lp_editor_id : p.creative_editor_id) : null
  }

  for (const [key, list] of stageEvents) {
    const sep = key.lastIndexOf(':')
    const cardId = key.slice(0, sep)
    const track = key.slice(sep + 1) as LbTrack
    const out = facts[track]

    let handedOff = false
    let shipped = false
    let clientReviewed = false
    let clientRounds = 0
    let open: { kind: 'build' | 'revision'; start: number } | null = null

    for (const e of list) {
      const at = Date.parse(e.created_at)
      const to = e.to_stage ?? ''
      if (to === 'in_progress') {
        // Back in progress after a hand-off means review sent it back.
        if (!open) open = { kind: handedOff ? 'revision' : 'build', start: at }
      } else if (to === 'revisions') {
        if (!shipped && (e.from_stage === 'client_review' || e.actor_label === 'client')) clientRounds++
        if (!open) open = { kind: 'revision', start: at }
      } else if (to === 'brief') {
        open = null // pulled back to the brief: whatever was running does not count
      } else if (HANDED_OFF.has(to)) {
        if (open && at - open.start >= MIN_WORK_MS) {
          const editorId = editorAt(cardId, track, at)
          if (editorId) {
            const credit = { editorId, day: easternDateOf(e.created_at), cardId, ms: workingMs(open.start, at) }
            ;(open.kind === 'build' ? out.builds : out.revisions).push(credit)
          }
        }
        open = null
        handedOff = true
        if (to === 'client_review') clientReviewed = true
        if (SHIPPED.has(to) && !shipped) {
          shipped = true // a reopened track that ships again is not a second project
          const editorId = editorAt(cardId, track, at)
          if (editorId) out.ships.push({ editorId, day: easternDateOf(e.created_at), cardId, clientReviewed, clientRounds })
        }
      }
    }
  }

  // LP internal review (lib/lp-review.ts). "Request changes" is a sub-step of
  // Internal Review, so it never shows up as a stage move; its story is carried
  // on the sent_to_client event that ends the loop.
  for (const e of events) {
    if (e.event_type !== 'sent_to_client' || e.track !== 'lp' || e.payload?.via !== 'lp_review_flow') continue
    const sentAt = Date.parse(e.created_at)
    const history = Array.isArray(e.payload.review_history) ? e.payload.review_history : []
    let changeRequests = 0
    let sentBackAt: number | null = null
    for (const h of history as Array<{ kind?: unknown; at?: unknown }>) {
      const at = typeof h?.at === 'string' ? Date.parse(h.at) : NaN
      if (Number.isNaN(at)) continue
      if (h.kind === 'changes_requested') {
        changeRequests++
        sentBackAt = at
      } else if (h.kind === 'resubmitted' && sentBackAt !== null) {
        const editorId = editorAt(e.card_id, 'lp', at)
        if (editorId && at - sentBackAt >= MIN_WORK_MS) {
          facts.lp.revisions.push({ editorId, day: easternDateOf(h.at as string), cardId: e.card_id, ms: workingMs(sentBackAt, at) })
        }
        sentBackAt = null
      }
    }
    const editorId = editorAt(e.card_id, 'lp', sentAt)
    if (editorId) facts.lp.internal.push({ editorId, day: easternDateOf(e.created_at), cardId: e.card_id, changeRequests })
  }

  return facts
}

// --- Periods -----------------------------------------------------------------

export type LbPeriod = 'month' | 'last_month' | '90d' | 'all'
export const LB_PERIODS: LbPeriod[] = ['month', 'last_month', '90d', 'all']

/** Inclusive Eastern dates. `from: null` means the start of the log. */
export interface DateRange { from: string | null; to: string }

const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** First day of the month `shift` months away from the one containing `iso`. */
function monthStart(iso: string, shift = 0): string {
  const d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + shift, 1))
  return d.toISOString().slice(0, 10)
}

const monthLabel = (iso: string) =>
  new Date(`${iso.slice(0, 7)}-01T12:00:00Z`).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })

export interface PeriodInfo {
  range: DateRange
  /** What "vs before" compares against; null for all time. */
  previous: DateRange | null
  label: string
  previousLabel: string | null
}

export function periodInfo(period: LbPeriod, today: string): PeriodInfo {
  if (period === 'month') {
    // Month to date against the same stretch of last month. Comparing three
    // days of this month with all of last month would read as a collapse.
    const prevStart = monthStart(today, -1)
    const lastOfPrev = addDays(monthStart(today), -1)
    const sameDay = addDays(prevStart, Number(today.slice(8, 10)) - 1)
    return {
      range: { from: monthStart(today), to: today },
      previous: { from: prevStart, to: sameDay < lastOfPrev ? sameDay : lastOfPrev },
      label: monthLabel(today),
      previousLabel: `the same point in ${monthLabel(prevStart)}`,
    }
  }
  if (period === 'last_month') {
    const start = monthStart(today, -1)
    const before = monthStart(today, -2)
    return {
      range: { from: start, to: addDays(monthStart(today), -1) },
      previous: { from: before, to: addDays(start, -1) },
      label: monthLabel(start),
      previousLabel: monthLabel(before),
    }
  }
  if (period === '90d') {
    return {
      range: { from: addDays(today, -89), to: today },
      previous: { from: addDays(today, -179), to: addDays(today, -90) },
      label: 'Last 90 days',
      previousLabel: 'the 90 days before',
    }
  }
  return { range: { from: null, to: today }, previous: null, label: 'All time', previousLabel: null }
}

const within = (day: string, r: DateRange) => (r.from === null || day >= r.from) && day <= r.to

// --- The board ---------------------------------------------------------------

export interface LbRow {
  id: string
  name: string
  /** 1-based, by shipped count; ties share a rank. */
  rank: number
  shipped: number
  /** Shipped in the comparison period; null when there is none. */
  shippedBefore: number | null
  /** Creative track: creatives on the projects shipped. Null when not loaded. */
  assets: number | null
  buildMedianMs: number | null
  buildCount: number
  revisionMedianMs: number | null
  revisionCount: number
  /** Shipped without the client sending it back, of those that saw client review. */
  firstPass: number
  firstPassOf: number
  /** LP: sent to the client without internal review requesting changes. */
  internalClean: number
  internalOf: number
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Shipped project ids on a track in a range: what the asset count is read for. */
export function shippedCardIds(facts: LeaderboardFacts, track: LbTrack, range: DateRange): string[] {
  return [...new Set(facts[track].ships.filter(s => within(s.day, range)).map(s => s.cardId))]
}

export function buildRows(args: {
  facts: LeaderboardFacts
  track: LbTrack
  range: DateRange
  previous: DateRange | null
  /** profile id → display name. People not in it (removed accounts) are left out. */
  names: Map<string, string>
  /** project id → creatives on it. Omit to leave the column out. */
  assetCounts?: Map<string, number> | null
}): LbRow[] {
  const { facts, track, range, previous, names, assetCounts } = args
  const t = facts[track]

  type Acc = Omit<LbRow, 'rank' | 'buildMedianMs' | 'revisionMedianMs' | 'buildCount' | 'revisionCount'> & { builds: number[]; revisions: number[] }
  const acc = new Map<string, Acc>()
  const get = (id: string): Acc | null => {
    const name = names.get(id)
    if (!name) return null
    let a = acc.get(id)
    if (!a) {
      a = {
        id, name, shipped: 0, shippedBefore: previous ? 0 : null, assets: assetCounts ? 0 : null,
        firstPass: 0, firstPassOf: 0, internalClean: 0, internalOf: 0, builds: [], revisions: [],
      }
      acc.set(id, a)
    }
    return a
  }

  for (const s of t.ships) {
    if (within(s.day, range)) {
      const a = get(s.editorId)
      if (!a) continue
      a.shipped++
      if (a.assets !== null) a.assets += assetCounts?.get(s.cardId) ?? 0
      if (s.clientReviewed) {
        a.firstPassOf++
        if (s.clientRounds === 0) a.firstPass++
      }
    }
  }
  for (const b of t.builds) if (within(b.day, range)) get(b.editorId)?.builds.push(b.ms)
  for (const r of t.revisions) if (within(r.day, range)) get(r.editorId)?.revisions.push(r.ms)
  for (const i of t.internal) {
    if (!within(i.day, range)) continue
    const a = get(i.editorId)
    if (!a) continue
    a.internalOf++
    if (i.changeRequests === 0) a.internalClean++
  }
  // Only for people already on the board: someone who shipped last month and
  // has nothing this month is not listed with a zero.
  if (previous) {
    for (const s of t.ships) {
      const a = acc.get(s.editorId)
      if (a && within(s.day, previous)) a.shippedBefore = (a.shippedBefore ?? 0) + 1
    }
  }

  const rows = [...acc.values()].map(({ builds, revisions, ...rest }): LbRow => ({
    ...rest,
    rank: 0,
    buildMedianMs: median(builds),
    buildCount: builds.length,
    revisionMedianMs: median(revisions),
    revisionCount: revisions.length,
  }))
  rows.sort((a, b) =>
    b.shipped - a.shipped
    || (b.assets ?? 0) - (a.assets ?? 0)
    || (a.buildMedianMs ?? Infinity) - (b.buildMedianMs ?? Infinity)
    || a.name.localeCompare(b.name))
  rows.forEach((r, i) => {
    r.rank = i > 0 && rows[i - 1].shipped === r.shipped ? rows[i - 1].rank : i + 1
  })
  return rows
}

export type LbCategory = 'shipped' | 'build' | 'revision' | 'first_pass'

/** The people who qualify for a category, best first. Speed and first-pass
 *  need MIN_SAMPLE results so one lucky card cannot top the board. */
export function leaders(rows: LbRow[], category: LbCategory): LbRow[] {
  const byName = (a: LbRow, b: LbRow) => a.name.localeCompare(b.name)
  if (category === 'shipped') {
    return rows.filter(r => r.shipped > 0).sort((a, b) => b.shipped - a.shipped || byName(a, b))
  }
  if (category === 'build') {
    return rows.filter(r => r.buildCount >= MIN_SAMPLE)
      .sort((a, b) => a.buildMedianMs! - b.buildMedianMs! || byName(a, b))
  }
  if (category === 'revision') {
    return rows.filter(r => r.revisionCount >= MIN_SAMPLE)
      .sort((a, b) => a.revisionMedianMs! - b.revisionMedianMs! || byName(a, b))
  }
  return rows.filter(r => r.firstPassOf >= MIN_SAMPLE)
    .sort((a, b) => b.firstPass / b.firstPassOf - a.firstPass / a.firstPassOf || b.firstPassOf - a.firstPassOf || byName(a, b))
}

/** "6 h", "1.4 days". Durations are weekday time, so a day is 24 weekday hours. */
export function formatWorkingTime(ms: number): string {
  const hours = ms / 3_600_000
  if (hours < 1) return '<1 h'
  if (hours < 24) return `${Math.round(hours)} h`
  const days = hours / 24
  return `${days.toFixed(1).replace(/\.0$/, '')} ${days === 1 ? 'day' : 'days'}`
}
