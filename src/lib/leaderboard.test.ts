// Run: node --import jiti/register --test src/lib/leaderboard.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  buildRows, computeFacts, coverage, formatWorkingTime, inFlightByEditor, leaders, periodInfo, sentCardIds, workingMs,
  type LbEvent, type LbProject, type LbTrack,
} from './leaderboard'

const HOUR = 3_600_000
const names = new Map([['ana', 'Ana'], ['ben', 'Ben'], ['cy', 'Cy']])
const ALL = { from: null, to: '2026-12-31' }

// Timestamps are written in UTC at midday so the Eastern date is the same day.
const at = (day: string, hour = 16) => `${day}T${String(hour).padStart(2, '0')}:00:00Z`

function move(card: string, track: LbTrack, from: string, to: string, when: string, actor = 'pm@x.com'): LbEvent {
  return { event_type: 'stage_changed', card_id: card, track, from_stage: from, to_stage: to, actor_label: actor, payload: {}, created_at: when }
}
function assign(card: string, track: LbTrack, assignee: string | null, previous: string | null, when: string): LbEvent {
  return { event_type: 'assigned', card_id: card, track, from_stage: null, to_stage: null, actor_label: 'pm@x.com', payload: { assignee_id: assignee, previous_assignee_id: previous }, created_at: when }
}
const project = (id: string, lp: string | null, creative: string | null, more: Partial<LbProject> = {}): LbProject =>
  ({ id, lp_editor_id: lp, creative_editor_id: creative, lp_stage: 'brief', creatives_stage: 'brief', is_complete: false, due_date: null, lp_url: null, ...more })

test('workingMs leaves weekends out', () => {
  // Fri 2026-11-06 16:00 → Mon 2026-11-09 16:00 is one weekday day, not three.
  assert.equal(workingMs(Date.parse(at('2026-11-06')), Date.parse(at('2026-11-09'))), 24 * HOUR)
  // Tue → Wed, no weekend in between.
  assert.equal(workingMs(Date.parse(at('2026-11-03')), Date.parse(at('2026-11-04'))), 24 * HOUR)
  // Entirely inside a Saturday: counted at face value, not as zero.
  assert.equal(workingMs(Date.parse(at('2026-11-07', 10)), Date.parse(at('2026-11-07', 14))), 4 * HOUR)
  assert.equal(workingMs(5, 5), 0)
})

test('a clean run: build, client review, ship', () => {
  const facts = computeFacts([
    move('p1', 'lp', 'brief', 'in_progress', at('2026-11-02', 14)),
    move('p1', 'lp', 'in_progress', 'internal_review', at('2026-11-03', 14)),
    move('p1', 'lp', 'internal_review', 'client_review', at('2026-11-04', 14)),
    move('p1', 'lp', 'client_review', 'ready', at('2026-11-05', 14)),
    move('p1', 'lp', 'ready', 'live', at('2026-11-10', 14)),
  ], [project('p1', 'ana', null)])

  assert.deepEqual(facts.lp.builds, [{ editorId: 'ana', day: '2026-11-03', cardId: 'p1', ms: 24 * HOUR }])
  // Credited once, at Ready; going Live later is not a second ship.
  assert.deepEqual(facts.lp.ships, [{ editorId: 'ana', day: '2026-11-05', cardId: 'p1', clientReviewed: true, clientRounds: 0 }])
  assert.equal(facts.lp.revisions.length, 0)
  assert.equal(facts.firstEventDay, '2026-11-02')

  const [row] = buildRows({ facts, track: 'lp', range: ALL, previous: null, names })
  assert.equal(row.shipped, 1)
  assert.equal(row.firstPass, 1)
  assert.equal(row.firstPassOf, 1)
  assert.equal(row.buildMedianMs, 24 * HOUR)
  assert.equal(row.sentBefore, null)
  // Sent is dated when it first reached the client, a day before it was approved.
  assert.deepEqual(facts.lp.sent, [{ editorId: 'ana', day: '2026-11-04', cardId: 'p1' }])
  assert.equal(row.sent, 1)
  assert.equal(row.assets, null)
})

test('client revisions count as rounds and as turnaround', () => {
  const facts = computeFacts([
    move('p1', 'creative', 'brief', 'in_progress', at('2026-11-02', 14)),
    move('p1', 'creative', 'in_progress', 'client_review', at('2026-11-02', 20)),
    move('p1', 'creative', 'client_review', 'revisions', at('2026-11-03', 14), 'client'),
    // Editor picks it up; the clock keeps running from when it was sent back.
    move('p1', 'creative', 'revisions', 'in_progress', at('2026-11-03', 15)),
    move('p1', 'creative', 'in_progress', 'client_review', at('2026-11-03', 20)),
    move('p1', 'creative', 'client_review', 'revisions', at('2026-11-04', 14)),
    move('p1', 'creative', 'revisions', 'client_review', at('2026-11-04', 16)),
    move('p1', 'creative', 'client_review', 'live', at('2026-11-05', 14)),
  ], [project('p1', null, 'ben')])

  assert.deepEqual(facts.creative.revisions.map(r => r.ms), [6 * HOUR, 2 * HOUR])
  assert.equal(facts.creative.builds[0].ms, 6 * HOUR)
  assert.equal(facts.creative.ships[0].clientRounds, 2)

  const [row] = buildRows({ facts, track: 'creative', range: ALL, previous: null, names, assetCounts: new Map([['p1', 12]]) })
  assert.equal(row.firstPass, 0)
  assert.equal(row.firstPassOf, 1)
  assert.equal(row.revisionMedianMs, 4 * HOUR)
  assert.equal(row.assets, 12)
})

test('board drags and pull-backs are not work', () => {
  const facts = computeFacts([
    // Dragged across the board: 30 seconds in progress.
    move('p1', 'lp', 'brief', 'in_progress', '2026-11-02T14:00:00Z'),
    move('p1', 'lp', 'in_progress', 'live', '2026-11-02T14:00:30Z'),
    // Started, then pulled back to brief; the real build starts later.
    move('p2', 'lp', 'brief', 'in_progress', at('2026-11-02', 14)),
    move('p2', 'lp', 'in_progress', 'brief', at('2026-11-03', 14)),
    move('p2', 'lp', 'brief', 'in_progress', at('2026-11-04', 14)),
    move('p2', 'lp', 'in_progress', 'internal_review', at('2026-11-04', 18)),
  ], [project('p1', 'ana', null), project('p2', 'ana', null)])

  assert.deepEqual(facts.lp.builds.map(b => [b.cardId, b.ms]), [['p2', 4 * HOUR]])
  // Still shipped, but it never went through client review, so it is not
  // evidence of a first-time approval either way.
  assert.equal(facts.lp.ships[0].clientReviewed, false)
  const [row] = buildRows({ facts, track: 'lp', range: ALL, previous: null, names })
  assert.equal(row.shipped, 1)
  assert.equal(row.firstPassOf, 0)
})

test('credit follows whoever was assigned at the time', () => {
  const facts = computeFacts([
    move('p1', 'lp', 'brief', 'in_progress', at('2026-11-02', 14)),
    move('p1', 'lp', 'in_progress', 'client_review', at('2026-11-03', 14)),
    // Ana built it; Ben takes over for the revisions and the finish.
    assign('p1', 'lp', 'ben', 'ana', at('2026-11-04', 10)),
    move('p1', 'lp', 'client_review', 'revisions', at('2026-11-04', 14), 'client'),
    move('p1', 'lp', 'revisions', 'client_review', at('2026-11-04', 20)),
    move('p1', 'lp', 'client_review', 'ready', at('2026-11-05', 14)),
  ], [project('p1', 'ben', null)])

  assert.equal(facts.lp.builds[0].editorId, 'ana')
  assert.equal(facts.lp.revisions[0].editorId, 'ben')
  assert.equal(facts.lp.ships[0].editorId, 'ben')
})

test('an assignment the log missed: the later known editor wins', () => {
  const run = (card: string) => [
    move(card, 'lp', 'brief', 'in_progress', at('2026-11-02', 14)),
    move(card, 'lp', 'in_progress', 'client_review', at('2026-11-03', 14)),
    move(card, 'lp', 'client_review', 'ready', at('2026-11-05', 14)),
  ]
  const facts = computeFacts([
    // Logged to Ana from the project page, then handed to Ben on the pipeline
    // card, which wrote nothing to the log. The project says Ben.
    assign('p1', 'lp', 'ana', null, at('2026-11-01', 10)),
    ...run('p1'),
    // Same gap, but a later logged change shows Ben held it before Cy took over.
    assign('p2', 'lp', 'ana', null, at('2026-11-01', 10)),
    ...run('p2'),
    assign('p2', 'lp', 'cy', 'ben', at('2026-11-20', 10)),
    // Log and project agree: nothing to correct.
    assign('p3', 'lp', 'ana', null, at('2026-11-01', 10)),
    ...run('p3'),
    // Unassigned since (or the account was removed): the logged editor keeps it.
    assign('p4', 'lp', 'ana', null, at('2026-11-01', 10)),
    ...run('p4'),
  ], [project('p1', 'ben', null), project('p2', 'cy', null), project('p3', 'ana', null), project('p4', null, null)])

  const who = (list: Array<{ cardId: string; editorId: string }>) => Object.fromEntries(list.map(x => [x.cardId, x.editorId]))
  assert.deepEqual(who(facts.lp.ships), { p1: 'ben', p2: 'ben', p3: 'ana', p4: 'ana' })
  assert.deepEqual(who(facts.lp.builds), { p1: 'ben', p2: 'ben', p3: 'ana', p4: 'ana' })
})

test('a reopened track is not shipped twice, and unassigned work credits nobody', () => {
  const facts = computeFacts([
    move('p1', 'lp', 'client_review', 'live', at('2026-11-02')),
    move('p1', 'lp', 'live', 'internal_review', at('2026-11-03')),
    move('p1', 'lp', 'internal_review', 'live', at('2026-11-04')),
    // A creatives-only project still drags its empty LP track along.
    move('p2', 'lp', 'client_review', 'live', at('2026-11-02')),
    // Historical name for live.
    move('p3', 'creative', 'client_review', 'done', at('2026-07-20')),
  ], [project('p1', 'ana', null), project('p2', null, 'ben'), project('p3', null, 'ben')])

  assert.deepEqual(facts.lp.ships.map(s => s.cardId), ['p1'])
  assert.deepEqual(facts.creative.ships.map(s => s.cardId), ['p3'])
})

test('LP internal review history: change requests and resubmit turnaround', () => {
  const sent = (card: string, when: string, history: unknown[]): LbEvent => ({
    event_type: 'sent_to_client', card_id: card, track: 'lp', from_stage: null, to_stage: null,
    actor_label: 'omkar@x.com', payload: { via: 'lp_review_flow', review_history: history }, created_at: when,
  })
  const facts = computeFacts([
    sent('p1', at('2026-11-05'), [
      { kind: 'submitted', at: at('2026-11-03', 14), by: 'Ana' },
      { kind: 'changes_requested', at: at('2026-11-03', 16), by: 'Omkar' },
      { kind: 'resubmitted', at: at('2026-11-03', 19), by: 'Ana' },
      { kind: 'approved', at: at('2026-11-04', 14), by: 'Omkar' },
    ]),
    sent('p2', at('2026-11-06'), [
      { kind: 'submitted', at: at('2026-11-05', 14), by: 'Ana' },
      { kind: 'approved', at: at('2026-11-05', 18), by: 'Omkar' },
    ]),
    // Sent by a plain stage move: says nothing about internal review.
    { ...sent('p3', at('2026-11-06'), []), payload: { via: 'stage_change' } },
  ], [project('p1', 'ana', null), project('p2', 'ana', null), project('p3', 'ana', null)])

  assert.deepEqual(facts.lp.internal.map(i => [i.cardId, i.changeRequests]), [['p1', 1], ['p2', 0]])
  assert.deepEqual(facts.lp.revisions.map(r => r.ms), [3 * HOUR])
  const [row] = buildRows({ facts, track: 'lp', range: ALL, previous: null, names })
  assert.equal(row.internalClean, 1)
  assert.equal(row.internalOf, 2)
})

test('periods: month to date compares with the same stretch of last month', () => {
  const month = periodInfo('month', '2026-12-10')
  assert.deepEqual(month.range, { from: '2026-12-01', to: '2026-12-10' })
  assert.deepEqual(month.previous, { from: '2026-11-01', to: '2026-11-10' })
  assert.equal(month.label, 'December')

  // The 31st has no twin in a 30-day month: clamp to its last day.
  assert.deepEqual(periodInfo('month', '2026-12-31').previous, { from: '2026-11-01', to: '2026-11-30' })
  // Across a year boundary.
  assert.deepEqual(periodInfo('last_month', '2027-01-15').range, { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(periodInfo('last_month', '2027-01-15').previous, { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual(periodInfo('90d', '2026-12-10').range, { from: '2026-09-12', to: '2026-12-10' })
  assert.deepEqual(periodInfo('90d', '2026-12-10').previous, { from: '2026-06-14', to: '2026-09-11' })
  assert.equal(periodInfo('all', '2026-12-10').previous, null)
})

test('rows: period filter, comparison, ranking with ties, removed accounts', () => {
  const ship = (card: string, day: string) => move(card, 'lp', 'client_review', 'ready', at(day))
  const facts = computeFacts([
    ship('a1', '2026-12-02'), ship('a2', '2026-12-03'), ship('a3', '2026-11-04'),
    ship('b1', '2026-12-02'), ship('b2', '2026-12-05'),
    ship('c1', '2026-12-04'),
    ship('c0', '2026-11-20'), // outside both windows
    ship('gone1', '2026-12-02'),
  ], [
    project('a1', 'ana', null), project('a2', 'ana', null), project('a3', 'ana', null),
    project('b1', 'ben', null), project('b2', 'ben', null),
    project('c1', 'cy', null), project('c0', 'cy', null),
    project('gone1', 'deleted-profile', null),
  ])
  const { range, previous } = periodInfo('month', '2026-12-10')
  const rows = buildRows({ facts, track: 'lp', range, previous, names })

  assert.deepEqual(rows.map(r => [r.name, r.rank, r.sent, r.sentBefore]), [
    ['Ana', 1, 2, 1],
    ['Ben', 1, 2, 0],
    ['Cy', 3, 1, 0],
  ])
  assert.deepEqual(sentCardIds(facts, 'lp', range).sort(), ['a1', 'a2', 'b1', 'b2', 'c1', 'gone1'])
  assert.equal(buildRows({ facts, track: 'creative', range, previous, names }).length, 0)
})

test('finished work the log never saw is counted on its launch date', () => {
  const live = { lp_stage: 'live', creatives_stage: 'live', lp_url: 'https://x.com/lp' }
  const facts = computeFacts([
    // Logged ship: must not be counted a second time from the project row.
    move('new', 'lp', 'client_review', 'live', at('2026-11-03')),
  ], [
    project('new', 'ana', 'ben', { ...live, due_date: '2026-11-05' }),
    // Finished in May, before any event existed.
    project('old', 'ana', 'ben', { ...live, is_complete: true, due_date: '2026-05-10' }),
    // Archived with a stale stage value still counts as finished.
    project('archived', 'ana', null, { is_complete: true, lp_stage: 'client_review', lp_url: 'https://x.com/a', due_date: '2026-04-02' }),
    // Still being worked on: not done.
    project('wip', 'ana', 'ben', { lp_stage: 'in_progress', creatives_stage: 'client_review', due_date: '2026-12-20' }),
    // Marked ready ahead of a launch date still to come: dated today, not next year.
    project('early', 'ana', null, { lp_stage: 'ready', lp_url: 'https://x.com/e', due_date: '2027-01-15' }),
    // Finished, but nobody was ever assigned to the page.
    project('nobody', null, 'ben', { ...live, due_date: '2026-06-01' }),
    // Creatives-only: its LP track went live with the card but there is no page.
    project('no-lp', null, 'ben', { lp_stage: 'live', creatives_stage: 'live', due_date: '2026-06-01' }),
  ], '2026-12-10')

  assert.deepEqual(facts.lp.ships.map(s => [s.cardId, s.day, !!s.estimated]), [
    ['new', '2026-11-03', false],
    ['old', '2026-05-10', true],
    ['archived', '2026-04-02', true],
    ['early', '2026-12-10', true],
  ])
  assert.deepEqual(facts.lp.unassigned, [{ day: '2026-06-01', cardId: 'nobody' }])
  // 'new' creatives have no logged ship, so they fall back too; 'wip' does not.
  assert.deepEqual(facts.creative.ships.map(s => s.cardId).sort(), ['new', 'no-lp', 'nobody', 'old'])

  const [row] = buildRows({ facts, track: 'lp', range: ALL, previous: null, names })
  assert.equal(row.shipped, 4)
  assert.equal(row.sent, 4) // the logged one and the three dated by launch
  assert.equal(row.firstPassOf, 0) // no approval data for the estimated ones
  assert.deepEqual(coverage(facts, 'lp', ALL, names), { estimated: 3, unassigned: 1, formerAccounts: 0 })
  // Period views only pick up what falls inside them.
  assert.deepEqual(coverage(facts, 'lp', { from: '2026-12-01', to: '2026-12-10' }, names), { estimated: 1, unassigned: 0, formerAccounts: 0 })
})

test('an unassigned logged ship is reported, and hidden people are left off', () => {
  const facts = computeFacts([
    move('p1', 'lp', 'client_review', 'live', at('2026-11-03')),
    move('p2', 'lp', 'client_review', 'live', at('2026-11-04')),
    move('p3', 'lp', 'client_review', 'live', at('2026-11-05')),
    move('p4', 'lp', 'client_review', 'live', at('2026-11-06')),
  ], [
    project('p1', null, null, { lp_stage: 'live', lp_url: 'https://x.com/1', due_date: '2026-11-03' }),
    project('p2', 'ana', null), project('p3', 'ben', null), project('p4', 'left-the-team', null),
  ])
  assert.deepEqual(facts.lp.unassigned, [{ day: '2026-11-03', cardId: 'p1' }])

  const hidden = new Set(['ben'])
  const rows = buildRows({ facts, track: 'lp', range: ALL, previous: null, names, hidden })
  assert.deepEqual(rows.map(r => r.name), ['Ana'])
  // Hiding someone is a choice, not missing data; a deleted account is.
  assert.deepEqual(coverage(facts, 'lp', ALL, names, hidden), { estimated: 0, unassigned: 1, formerAccounts: 1 })
})

test('sent to client: once per page, and it sets the order', () => {
  const facts = computeFacts([
    // Ana: two pages with the client, neither approved yet.
    move('a1', 'lp', 'internal_review', 'client_review', at('2026-12-02')),
    move('a2', 'lp', 'internal_review', 'client_review', at('2026-12-03')),
    // Ben: one page, back and forth with the client, then approved.
    move('b1', 'lp', 'internal_review', 'client_review', at('2026-12-01')),
    move('b1', 'lp', 'client_review', 'revisions', at('2026-12-02'), 'client'),
    move('b1', 'lp', 'revisions', 'client_review', at('2026-12-03')),
    move('b1', 'lp', 'client_review', 'ready', at('2026-12-04')),
  ], [
    project('a1', 'ana', null), project('a2', 'ana', null), project('b1', 'ben', null),
    // With the client today, but the hand-over was never logged.
    project('c1', 'cy', null, { lp_stage: 'client_review', due_date: '2026-12-05' }),
    // Still being built: not sent.
    project('c2', 'cy', null, { lp_stage: 'in_progress', due_date: '2026-12-05' }),
  ], '2026-12-10')

  assert.deepEqual(facts.lp.sent.map(s => [s.cardId, s.day]), [
    ['b1', '2026-12-01'], ['a1', '2026-12-02'], ['a2', '2026-12-03'], ['c1', '2026-12-05'],
  ])
  const rows = buildRows({ facts, track: 'lp', range: ALL, previous: null, names })
  // Ana leads on sent although Ben is the only one with a page shipped.
  assert.deepEqual(rows.map(r => [r.name, r.rank, r.sent, r.shipped]), [
    ['Ana', 1, 2, 0],
    ['Ben', 2, 1, 1],
    ['Cy', 2, 1, 0],
  ])
})

test('in flight: assigned, past the brief, not finished', () => {
  const projects = [
    project('p1', 'ana', 'ben', { lp_stage: 'client_review', creatives_stage: 'in_progress' }),
    project('p2', 'ana', null, { lp_stage: 'revisions' }),
    project('p3', 'ana', null, { lp_stage: 'brief' }),          // not started
    project('p4', 'ana', null, { lp_stage: 'ready' }),          // finished
    project('p5', 'ana', null, { lp_stage: 'client_review', is_complete: true }), // archived
    project('p6', null, null, { lp_stage: 'in_progress' }),     // nobody's
  ]
  assert.deepEqual([...inFlightByEditor(projects, 'lp')], [['ana', { total: 2, withClient: 1 }]])
  assert.deepEqual([...inFlightByEditor(projects, 'creative')], [['ben', { total: 1, withClient: 0 }]])

  const facts = computeFacts([move('p4', 'lp', 'client_review', 'ready', at('2026-11-03'))], projects)
  const [row] = buildRows({ facts, track: 'lp', range: ALL, previous: null, names, inFlight: inFlightByEditor(projects, 'lp') })
  assert.deepEqual([row.sent, row.shipped, row.inFlight, row.withClient], [1, 1, 2, 1])
})

test('leaders need three samples for speed and first-pass', () => {
  const base = { rank: 1, sent: 0, sentBefore: null, assets: null, internalClean: 0, internalOf: 0, inFlight: 0, withClient: 0 }
  const rows = [
    { ...base, id: 'ana', name: 'Ana', sent: 6, shipped: 5, buildMedianMs: 30 * HOUR, buildCount: 4, revisionMedianMs: 2 * HOUR, revisionCount: 2, firstPass: 3, firstPassOf: 4 },
    { ...base, id: 'ben', name: 'Ben', sent: 4, shipped: 3, buildMedianMs: 10 * HOUR, buildCount: 3, revisionMedianMs: 5 * HOUR, revisionCount: 3, firstPass: 3, firstPassOf: 3 },
    // One fast card does not top the board.
    { ...base, id: 'cy', name: 'Cy', shipped: 0, buildMedianMs: 1 * HOUR, buildCount: 1, revisionMedianMs: null, revisionCount: 0, firstPass: 1, firstPassOf: 1 },
  ]
  assert.deepEqual(leaders(rows, 'sent').map(r => r.name), ['Ana', 'Ben'])
  assert.deepEqual(leaders(rows, 'build').map(r => r.name), ['Ben', 'Ana'])
  assert.deepEqual(leaders(rows, 'revision').map(r => r.name), ['Ben'])
  assert.deepEqual(leaders(rows, 'first_pass').map(r => r.name), ['Ben', 'Ana'])
})

test('formatWorkingTime', () => {
  assert.equal(formatWorkingTime(20 * 60_000), '<1 h')
  assert.equal(formatWorkingTime(6.4 * HOUR), '6 h')
  assert.equal(formatWorkingTime(24 * HOUR), '1 day')
  assert.equal(formatWorkingTime(33.6 * HOUR), '1.4 days')
})
