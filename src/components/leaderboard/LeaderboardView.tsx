// The /leaderboard page body. No hooks and no data fetching: period and track
// are links, so it renders from the server component as-is.
//
// The page is deliberately light on words. A lane per person, a bar for what
// they have sent to clients, a handful of figures, and the definitions folded
// away at the bottom for whoever wants them.

import Link from 'next/link'
import { BadgeCheck, ChevronRight, RefreshCw, Zap } from 'lucide-react'
import Avatar from '@/components/Avatar'
import type { LeaderboardData } from '@/lib/leaderboard-load'
import {
  MIN_SAMPLE, formatWorkingTime, leaders,
  type LbPeriod, type LbRow, type LbTrack,
} from '@/lib/leaderboard'
import s from './leaderboard.module.css'

const TRACKS: Array<{ id: LbTrack; label: string }> = [
  { id: 'lp', label: 'Landing pages' },
  { id: 'creative', label: 'Creatives' },
]

const PERIODS: Array<{ id: LbPeriod; label: string }> = [
  { id: 'month', label: 'This month' },
  { id: 'last_month', label: 'Last month' },
  { id: '90d', label: '90 days' },
  { id: 'all', label: 'All time' },
]

const pct = (n: number, of: number) => `${Math.round((n / of) * 100)}%`

const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

function Segmented<T extends string>({ options, active, hrefFor, label }: {
  options: Array<{ id: T; label: string }>
  active: T
  hrefFor: (id: T) => string
  label: string
}) {
  return (
    <nav aria-label={label} style={{
      display: 'inline-flex', padding: 3, gap: 2, borderRadius: 9,
      background: 'var(--surface-1)', border: '1px solid var(--border)',
    }}>
      {options.map(o => {
        const on = o.id === active
        return (
          <Link key={o.id} href={hrefFor(o.id)} aria-current={on ? 'page' : undefined} style={{
            padding: '6px 12px', borderRadius: 6, fontSize: 'var(--text-base)', whiteSpace: 'nowrap',
            fontWeight: on ? 600 : 500, textDecoration: 'none',
            color: on ? 'var(--accent)' : 'var(--text-secondary)',
            background: on ? 'var(--accent-muted)' : 'transparent',
          }}>
            {o.label}
          </Link>
        )
      })}
    </nav>
  )
}

/** One line telling the viewer where they stand and what it takes to move up. */
function chaseLine(rows: LbRow[], viewerId: string | null, onTrack: boolean, unit: (n: number) => string): string | null {
  const i = rows.findIndex(r => r.id === viewerId)
  const me = i >= 0 ? rows[i] : null
  if (!me || me.sent === 0) return onTrack ? `Send a ${unit(1)} to a client to get on the board.` : null
  if (me.rank === 1) {
    const level = rows.find(r => r.rank === 1 && r.id !== me.id)
    if (level) return `You're level with ${level.name} at the top.`
    const next = rows[i + 1]
    return next ? `You're in the lead, ${me.sent - next.sent} ahead of ${next.name}.` : `You're out in front.`
  }
  // The nearest person strictly ahead: passing a tie is not a move up.
  const ahead = rows.slice(0, i).reverse().find(r => r.sent > me.sent)
  if (!ahead) return null
  const gap = ahead.sent - me.sent
  return `${gap} more ${unit(gap)} and you're level with ${ahead.name}.`
}

export default function LeaderboardView({ data, period, track, viewerId, viewerOnTrack = false }: {
  data: LeaderboardData
  period: LbPeriod
  track: LbTrack
  viewerId: string | null
  /** The viewer is an editor on this track, so an empty lane is worth a nudge. */
  viewerOnTrack?: boolean
}) {
  const { rows } = data
  const isLp = track === 'lp'
  const unit = (n: number) => (isLp ? (n === 1 ? 'page' : 'pages') : (n === 1 ? 'project' : 'projects'))
  const things = (n: number) => (isLp ? (n === 1 ? 'landing page' : 'landing pages') : (n === 1 ? 'creative project' : 'creative projects'))
  const href = (t: LbTrack, p: LbPeriod) => `/leaderboard?track=${t}&period=${p}`
  const cov = data.coverage
  const showCreatives = !isLp && rows.some(r => r.assets !== null)

  const total = rows.reduce((sum, r) => sum + r.sent, 0)
  const top = Math.max(1, ...rows.map(r => r.sent))
  const when = period === 'all' ? 'so far' : period === '90d' ? 'in the last 90 days' : `in ${data.period.label}`
  const chase = chaseLine(rows, viewerId, viewerOnTrack, unit)

  // One title each, worn on the holder's lane instead of in a card of its own.
  const awards = new Map<string, Array<{ icon: React.ReactNode; label: string; title: string }>>()
  const give = (row: LbRow | undefined, icon: React.ReactNode, label: string, title: string) => {
    if (row) awards.set(row.id, [...(awards.get(row.id) ?? []), { icon, label, title }])
  }
  const fastBuild = leaders(rows, 'build')[0]
  const fastRevision = leaders(rows, 'revision')[0]
  const cleanest = leaders(rows, 'first_pass')[0]
  give(fastBuild, <Zap size={12} strokeWidth={2.2} aria-hidden />, 'Fastest builds',
    fastBuild ? `Median build of ${formatWorkingTime(fastBuild.buildMedianMs!)}` : '')
  give(fastRevision, <RefreshCw size={12} strokeWidth={2.2} aria-hidden />, 'Fastest revisions',
    fastRevision ? `Median turnaround of ${formatWorkingTime(fastRevision.revisionMedianMs!)}` : '')
  give(cleanest, <BadgeCheck size={12} strokeWidth={2.2} aria-hidden />, 'Most approved first time',
    cleanest ? `${cleanest.firstPass} of ${cleanest.firstPassOf} approved without changes` : '')

  const figures: Array<{ label: string; title: string; cell: (r: LbRow) => { text: string; title?: string; thin?: boolean } }> = [
    ...(showCreatives ? [{
      label: 'Creatives', title: 'Creatives on the projects sent',
      cell: (r: LbRow) => ({ text: r.assets ? String(r.assets) : '–', thin: !r.assets }),
    }] : []),
    {
      label: 'Live', title: 'Reached Ready or Live in this period',
      cell: r => ({ text: r.shipped ? String(r.shipped) : '–', thin: !r.shipped }),
    },
    {
      label: 'In flight', title: 'Started and not yet Ready or Live, as of today',
      cell: r => ({ text: r.inFlight ? String(r.inFlight) : '–', thin: !r.inFlight, title: r.inFlight ? `${r.withClient} with the client` : undefined }),
    },
    {
      label: 'Build', title: 'Median time from In Progress to the first hand-off',
      cell: r => r.buildMedianMs === null ? { text: '–', thin: true }
        : { text: formatWorkingTime(r.buildMedianMs), thin: r.buildCount < MIN_SAMPLE, title: `Median of ${r.buildCount}` },
    },
    {
      label: 'Revisions', title: 'Median time from being sent back to handing it back',
      cell: r => r.revisionMedianMs === null ? { text: '–', thin: true }
        : { text: formatWorkingTime(r.revisionMedianMs), thin: r.revisionCount < MIN_SAMPLE, title: `Median of ${r.revisionCount} rounds` },
    },
    {
      label: 'First time', title: 'Approved by the client without being sent back',
      cell: r => r.firstPassOf === 0 ? { text: '–', thin: true }
        : { text: pct(r.firstPass, r.firstPassOf), thin: r.firstPassOf < MIN_SAMPLE, title: `${r.firstPass} of ${r.firstPassOf}` },
    },
  ]

  return (
    <div className={s.page}>
      <div className={s.top}>
        <h1 className={s.title}>Leaderboard</h1>
        <div className={s.controls}>
          <Segmented label="Track" options={TRACKS} active={track} hrefFor={t => href(t, period)} />
          <Segmented label="Period" options={PERIODS} active={period} hrefFor={p => href(track, p)} />
        </div>
      </div>

      {data.error && (
        <div className={s.warn}>The stage history could not be read, so there is nothing to rank yet. ({data.error})</div>
      )}

      {rows.length === 0 ? (
        <>
          <p className={s.headline}>Nothing sent to a client {when} yet.</p>
          {chase && <p className={s.chase}>{chase}</p>}
        </>
      ) : (
        <>
          <p className={s.headline}><b>{total}</b> {things(total)} sent to clients {when}.</p>
          {chase && <p className={s.chase}>{chase}</p>}

          <ol className={s.lanes} style={{ '--figs': figures.length } as React.CSSProperties}>
            <li className={s.head} aria-hidden>
              <span />
              <span />
              <span />
              <span className={s.right} title="Handed to the client for the first time in this period">Sent to client</span>
              {figures.map(f => <span key={f.label} className={s.right} title={f.title}>{f.label}</span>)}
            </li>
            {rows.map((r, i) => {
              const me = r.id === viewerId
              const lead = r.rank === 1 && r.sent > 0
              const diff = r.sentBefore === null ? 0 : r.sent - r.sentBefore
              return (
                <li
                  key={r.id}
                  className={[s.lane, lead ? s.lead : '', me ? s.me : ''].join(' ')}
                  style={{ '--w': `${(r.sent / top) * 100}%`, '--i': i } as React.CSSProperties}
                >
                  <span className={s.rank}>{r.sent > 0 ? r.rank : '–'}</span>
                  <div className={s.who}>
                    <Avatar name={r.name} size={34} />
                    <div className={s.whoText}>
                      <div className={s.name}>
                        <span>{r.name}</span>
                        {me && <span className={s.you}>you</span>}
                      </div>
                      {awards.has(r.id) && (
                        <div className={s.awards}>
                          {awards.get(r.id)!.map(a => (
                            <span key={a.label} className={s.award} title={a.title}>{a.icon}{a.label}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className={s.race}>
                    <div className={s.track}>{r.sent > 0 && <div className={s.bar} />}</div>
                  </div>
                  <div className={s.sent}>
                    {diff !== 0 && (
                      <span className={diff > 0 ? s.up : s.down} title={`Compared with ${data.period.previousLabel}`}>
                        {diff > 0 ? `+${diff}` : `−${-diff}`}
                      </span>
                    )}
                    <span className={s.sentNum}>{r.sent}</span>
                  </div>
                  <div className={s.figs}>
                    {figures.map(f => {
                      const c = f.cell(r)
                      return (
                        <span key={f.label} className={[s.fig, c.thin ? s.thin : ''].join(' ')} title={c.title}>
                          <span className={s.figLabel}>{f.label}</span>{c.text}
                        </span>
                      )
                    })}
                  </div>
                </li>
              )
            })}
          </ol>
        </>
      )}

      <details className={s.how}>
        <summary><ChevronRight size={14} strokeWidth={2} aria-hidden />How it&apos;s counted</summary>
        <dl className={s.terms}>
          <dt>Sent to client</dt>
          <dd>Counted once, the first time {isLp ? 'a page goes' : 'a project\'s creatives go'} to the client. Going back after revisions is not counted again. This sets the order, because it is the part the editor controls.</dd>
          <dt>Live</dt>
          <dd>Reached Ready or Live.</dd>
          <dt>In flight</dt>
          <dd>Started and not finished, as of today. Hover for how many are with the client.</dd>
          <dt>Build</dt>
          <dd>In Progress to the first hand-off for review. The median, weekends left out.</dd>
          <dt>Revisions</dt>
          <dd>From being sent back, by the client or internal review, to handing it back.</dd>
          <dt>First time</dt>
          <dd>Of the work the client reviewed, the share approved without being sent back.</dd>
        </dl>
        <ul className={s.notes}>
          <li>Grey figures rest on fewer than {MIN_SAMPLE} results, and titles need {MIN_SAMPLE} or more.</li>
          <li>Everything comes from when cards are moved on the board{data.since ? `, starting ${longDate(data.since)}` : ''}. Move your card when you start and when you hand off.</li>
          {cov.estimated > 0 && (
            <li>{cov.estimated} live {things(cov.estimated)} {cov.estimated === 1 ? 'has' : 'have'} no logged finish and {cov.estimated === 1 ? 'is' : 'are'} counted on the launch date.</li>
          )}
          {cov.unassigned > 0 && (
            <li>{cov.unassigned} finished {things(cov.unassigned)} {cov.unassigned === 1 ? 'has' : 'have'} no {isLp ? 'LP' : 'creative'} editor assigned, so nobody is credited. Assign the editor and {cov.unassigned === 1 ? 'it counts' : 'they count'}.</li>
          )}
          {cov.formerAccounts > 0 && (
            <li>{cov.formerAccounts} {cov.formerAccounts === 1 ? 'was' : 'were'} done by accounts that have since been removed.</li>
          )}
        </ul>
      </details>
    </div>
  )
}
