// The /leaderboard page body. No hooks and no data fetching: period and track
// are links, so it renders from the server component as-is.

import Link from 'next/link'
import Avatar from '@/components/Avatar'
import { Empty, Panel, Pill, SectionTitle } from '@/components/dashboard/ui'
import type { LeaderboardData } from '@/lib/leaderboard-load'
import {
  MIN_SAMPLE, formatWorkingTime, leaders,
  type LbCategory, type LbPeriod, type LbRow, type LbTrack,
} from '@/lib/leaderboard'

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

function CategoryCard({ title, hint, ranked, value, detail, emptyText, viewerId }: {
  title: string
  hint: string
  ranked: LbRow[]
  value: (r: LbRow) => string
  detail: (r: LbRow) => string
  emptyText: string
  viewerId: string | null
}) {
  const [first, ...rest] = ranked
  return (
    <div style={{
      background: 'var(--surface-1)', border: '1px solid var(--border)', borderRadius: 12,
      padding: 'var(--space-4) var(--space-5)', minWidth: 0, display: 'flex', flexDirection: 'column',
    }}>
      <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
        {title}
      </div>
      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 3, marginBottom: 'var(--space-4)', lineHeight: 1.45 }}>
        {hint}
      </div>

      {!first ? (
        <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)', lineHeight: 1.5 }}>{emptyText}</div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Avatar name={first.name} size={36} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 'var(--text-md)', fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {first.name}{first.id === viewerId ? ' (you)' : ''}
              </div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 1 }}>{detail(first)}</div>
            </div>
            <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.02em', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
              {value(first)}
            </div>
          </div>

          {rest.length > 0 && (
            <div style={{ marginTop: 'var(--space-3)', paddingTop: 'var(--space-3)', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {rest.slice(0, 2).map((r, i) => (
                <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-sm)', minWidth: 0 }}>
                  <span style={{ width: 14, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{i + 2}</span>
                  <span style={{ flex: 1, minWidth: 0, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {r.name}{r.id === viewerId ? ' (you)' : ''}
                  </span>
                  <span style={{ color: 'var(--text-primary)', fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value(r)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** A number with what it is based on underneath. Dimmed when it rests on too
 *  few results to be ranked. */
function Stat({ value, basis, thin }: { value: string; basis: string; thin?: boolean }) {
  return (
    <div>
      <div style={{ color: thin ? 'var(--text-secondary)' : 'var(--text-primary)', fontWeight: 600 }}>{value}</div>
      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)', marginTop: 1 }}>{basis}</div>
    </div>
  )
}

const Dash = () => <span style={{ color: 'var(--text-muted)' }}>–</span>

function Change({ now, before }: { now: number; before: number }) {
  const diff = now - before
  if (diff === 0) return <span style={{ color: 'var(--text-muted)' }}>same</span>
  return (
    <span style={{ color: diff > 0 ? 'var(--success)' : 'var(--text-secondary)', fontWeight: 600 }}>
      {diff > 0 ? `+${diff}` : `−${-diff}`}
    </span>
  )
}

export default function LeaderboardView({ data, period, track, viewerId }: {
  data: LeaderboardData
  period: LbPeriod
  track: LbTrack
  viewerId: string | null
}) {
  const { rows } = data
  const isLp = track === 'lp'
  const unit = (n: number) => (isLp ? (n === 1 ? 'page' : 'pages') : (n === 1 ? 'project' : 'projects'))
  const things = (n: number) => (isLp ? (n === 1 ? 'landing page' : 'landing pages') : (n === 1 ? 'creative project' : 'creative projects'))
  const cov = data.coverage
  const href = (t: LbTrack, p: LbPeriod) => `/leaderboard?track=${t}&period=${p}`
  const showCreatives = !isLp && rows.some(r => r.assets !== null)
  const showChange = data.period.previous !== null
  const cat = (c: LbCategory) => leaders(rows, c)
  const needs = (what: string) => `Needs ${MIN_SAMPLE} or more ${what} in this period to be ranked.`

  const columns: Array<{ label: string; align?: 'right'; title?: string }> = [
    { label: '#' },
    { label: 'Editor' },
    { label: 'Shipped', align: 'right' },
    ...(showCreatives ? [{ label: 'Creatives', align: 'right' as const, title: 'Creatives on the projects shipped' }] : []),
    ...(showChange ? [{ label: 'Change', align: 'right' as const, title: `Shipped, compared with ${data.period.previousLabel}` }] : []),
    { label: 'In flight now', align: 'right' as const, title: 'Assigned today and past the brief, but not yet Ready or Live' },
    { label: 'Build time', title: 'Median time from In Progress to the first hand-off for review' },
    { label: 'Revision turnaround', title: 'Median time from being sent back to handing it back' },
    { label: 'Client approved first time', title: 'Shipped without the client sending it back' },
    ...(isLp ? [{ label: 'Passed internal review first time', title: 'Sent to the client without internal review requesting changes' }] : []),
  ]

  const th: React.CSSProperties = {
    padding: '8px 12px', whiteSpace: 'nowrap', fontSize: 10, fontWeight: 600, color: 'var(--text-muted)',
    textTransform: 'uppercase', letterSpacing: '0.07em', borderBottom: '1px solid var(--border)',
  }
  const td: React.CSSProperties = {
    padding: '10px 12px', color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums', verticalAlign: 'middle',
  }

  return (
    <div style={{ padding: 'var(--space-6) 32px 40px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 'var(--space-4)', flexWrap: 'wrap', marginBottom: 'var(--space-5)' }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.02em', marginBottom: 4 }}>
            Leaderboard
          </h1>
          <p style={{ fontSize: 'var(--text-base)', color: 'var(--text-muted)' }}>
            {data.period.label} · {isLp ? 'landing pages' : 'creatives'} · shipped work, speed and first-time approvals
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <Segmented label="Track" options={TRACKS} active={track} hrefFor={t => href(t, period)} />
          <Segmented label="Period" options={PERIODS} active={period} hrefFor={p => href(track, p)} />
        </div>
      </div>

      {data.error && (
        <div style={{
          padding: 'var(--space-4) var(--space-5)', marginBottom: 'var(--space-5)', borderRadius: 10,
          background: 'color-mix(in srgb, var(--warning) 10%, var(--surface-1))',
          border: '1px solid color-mix(in srgb, var(--warning) 35%, var(--border))',
          fontSize: 'var(--text-base)', color: 'var(--text-primary)', lineHeight: 1.6,
        }}>
          The stage history could not be read, so there is nothing to rank yet. ({data.error})
        </div>
      )}

      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))',
        gap: 'var(--space-3)', marginBottom: 'var(--space-6)',
      }}>
        <CategoryCard
          title="Most shipped"
          hint={isLp ? 'Landing pages that reached Ready or Live' : 'Creative projects that reached Ready or Live'}
          ranked={cat('shipped')}
          value={r => String(r.shipped)}
          detail={r => (showCreatives && r.assets ? `${unit(r.shipped)} · ${r.assets} creatives` : unit(r.shipped))}
          emptyText={`Nothing has shipped yet in this period.`}
          viewerId={viewerId}
        />
        <CategoryCard
          title="Fastest builds"
          hint="In Progress to first hand-off, weekends left out"
          ranked={cat('build')}
          value={r => formatWorkingTime(r.buildMedianMs!)}
          detail={r => `median of ${r.buildCount} builds`}
          emptyText={needs('finished builds')}
          viewerId={viewerId}
        />
        <CategoryCard
          title="Fastest revisions"
          hint="Sent back to handed back, weekends left out"
          ranked={cat('revision')}
          value={r => formatWorkingTime(r.revisionMedianMs!)}
          detail={r => `median of ${r.revisionCount} rounds`}
          emptyText={needs('revision rounds')}
          viewerId={viewerId}
        />
        <CategoryCard
          title="Approved first time"
          hint="Shipped without the client sending it back"
          ranked={cat('first_pass')}
          value={r => pct(r.firstPass, r.firstPassOf)}
          detail={r => `${r.firstPass} of ${r.firstPassOf} client reviews`}
          emptyText={needs('client-reviewed ships')}
          viewerId={viewerId}
        />
      </div>

      <SectionTitle title="Everyone" subtitle="Ordered by shipped work. Speed and approval figures in grey rest on fewer than three results." />
      <div style={{ background: 'var(--surface-1)', border: '1px solid var(--border)', borderRadius: 12, marginBottom: 'var(--space-3)', overflowX: 'auto' }}>
        {rows.length === 0 ? (
          <div style={{ padding: 'var(--space-3) var(--space-5)' }}>
            <Empty>No {isLp ? 'landing page' : 'creative'} work was logged in this period.</Empty>
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-base)' }}>
            <thead>
              <tr>
                {columns.map(c => (
                  <th key={c.label} title={c.title} style={{ ...th, textAlign: c.align ?? 'left' }}>{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const me = r.id === viewerId
                const border = i < rows.length - 1 ? '1px solid var(--border)' : 'none'
                const cell: React.CSSProperties = { ...td, borderBottom: border }
                return (
                  <tr key={r.id} style={{ background: me ? 'color-mix(in srgb, var(--accent) 7%, transparent)' : undefined }}>
                    <td style={{ ...cell, width: 36, color: 'var(--text-muted)', fontWeight: 600 }}>
                      {r.shipped > 0 ? r.rank : <Dash />}
                    </td>
                    <td style={cell}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <Avatar name={r.name} size={26} />
                        <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{r.name}</span>
                        {me && <Pill tone="accent">You</Pill>}
                      </div>
                    </td>
                    <td style={{ ...cell, textAlign: 'right', fontSize: 'var(--text-md)', fontWeight: 700 }}>{r.shipped}</td>
                    {showCreatives && <td style={{ ...cell, textAlign: 'right' }}>{r.assets ? r.assets : <Dash />}</td>}
                    {showChange && (
                      <td style={{ ...cell, textAlign: 'right' }}>
                        {r.shippedBefore === null ? <Dash /> : <Change now={r.shipped} before={r.shippedBefore} />}
                      </td>
                    )}
                    <td style={{ ...cell, textAlign: 'right' }}>
                      {r.inFlight === 0 ? <Dash /> : (
                        <Stat value={String(r.inFlight)} basis={r.withClient > 0 ? `${r.withClient} with client` : 'none with client'} />
                      )}
                    </td>
                    <td style={cell}>
                      {r.buildMedianMs === null ? <Dash /> : (
                        <Stat value={formatWorkingTime(r.buildMedianMs)} basis={`${r.buildCount} ${r.buildCount === 1 ? 'build' : 'builds'}`} thin={r.buildCount < MIN_SAMPLE} />
                      )}
                    </td>
                    <td style={cell}>
                      {r.revisionMedianMs === null ? <Dash /> : (
                        <Stat value={formatWorkingTime(r.revisionMedianMs)} basis={`${r.revisionCount} ${r.revisionCount === 1 ? 'round' : 'rounds'}`} thin={r.revisionCount < MIN_SAMPLE} />
                      )}
                    </td>
                    <td style={cell}>
                      {r.firstPassOf === 0 ? <Dash /> : (
                        <Stat value={pct(r.firstPass, r.firstPassOf)} basis={`${r.firstPass} of ${r.firstPassOf}`} thin={r.firstPassOf < MIN_SAMPLE} />
                      )}
                    </td>
                    {isLp && (
                      <td style={cell}>
                        {r.internalOf === 0 ? <Dash /> : (
                          <Stat value={pct(r.internalClean, r.internalOf)} basis={`${r.internalClean} of ${r.internalOf}`} thin={r.internalOf < MIN_SAMPLE} />
                        )}
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 'var(--space-6)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
        {cov.estimated > 0 && (
          <div>
            <strong style={{ color: 'var(--text-primary)' }}>{cov.estimated}</strong> of the shipped {things(cov.estimated)} above {cov.estimated === 1 ? 'was' : 'were'} finished
            before stage tracking began{data.since ? ` on ${longDate(data.since)}` : ''}. {cov.estimated === 1 ? 'It is' : 'They are'} counted on the launch date and {cov.estimated === 1 ? 'has' : 'have'} no speed or approval figures.
          </div>
        )}
        {cov.unassigned > 0 && (
          <div>
            <strong style={{ color: 'var(--text-primary)' }}>{cov.unassigned}</strong> more finished {things(cov.unassigned)} in this period {cov.unassigned === 1 ? 'is' : 'are'} not
            counted because no {isLp ? 'LP' : 'creative'} editor is assigned. Assign the editor on the project and it will count.
          </div>
        )}
        {cov.formerAccounts > 0 && (
          <div>
            <strong style={{ color: 'var(--text-primary)' }}>{cov.formerAccounts}</strong> more {cov.formerAccounts === 1 ? 'was' : 'were'} done by accounts that have since been removed.
          </div>
        )}
      </div>

      <Panel title="How this is counted" subtitle={data.since ? `From the pipeline's stage history, which starts ${longDate(data.since)}.` : "From the pipeline's stage history."}>
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
          <li><strong style={{ color: 'var(--text-primary)' }}>Shipped</strong>: counted once, the first time {isLp ? 'a landing page reaches' : 'a project\'s creatives reach'} Ready or Live, and credited to whoever was assigned at that moment. Work finished before stage tracking began is counted on its launch date.</li>
          <li><strong style={{ color: 'var(--text-primary)' }}>In flight now</strong>: what each person is carrying today, started but not yet Ready or Live. It is a snapshot, so it does not change with the period. Shipped plus in flight is everything they have worked on.</li>
          <li><strong style={{ color: 'var(--text-primary)' }}>Build time</strong>: from the move to In Progress until the first hand-off to review. The median, so one slow project does not drag the figure.</li>
          <li><strong style={{ color: 'var(--text-primary)' }}>Revision turnaround</strong>: from the moment work is sent back, by the client or by internal review, until it is handed back.</li>
          <li><strong style={{ color: 'var(--text-primary)' }}>Client approved first time</strong>: of the work that went through Client Review, the share that shipped without the client sending it back.</li>
          {isLp && <li><strong style={{ color: 'var(--text-primary)' }}>Passed internal review first time</strong>: pages sent to the client without internal review requesting changes (tracked since the review flow launched in October).</li>}
          <li>Times leave out Saturdays and Sundays. A card dragged straight across the board (under five minutes in a stage) is not counted as a build.</li>
          <li>All of it comes from when cards are moved on the board, so moving your card when you start and when you hand off is what keeps your numbers right.</li>
        </ul>
      </Panel>
    </div>
  )
}
