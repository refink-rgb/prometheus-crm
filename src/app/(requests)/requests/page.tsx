import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requestPeople, requestUser } from '@/lib/requests/access'
import { loadBrandReadiness, loadRequests } from '@/lib/requests/server'
import { STATUSES } from '@/lib/requests/model'
import { easternToday } from '@/lib/eastern'
import NewRequest from '@/components/requests/NewRequest'
import MissingTables from '@/components/requests/MissingTables'
import s from '@/components/requests/requests.module.css'

export const metadata = { title: 'Requests' }
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

export default async function RequestsPage() {
  const me = await requestUser()
  if (!me) notFound()
  const db = await createClient()
  const [list, brands, people] = await Promise.all([loadRequests(db), loadBrandReadiness(db), requestPeople()])
  if (list.missing) return <div className={s.page}><h1>Requests</h1><MissingTables /></div>

  type Row = (typeof list.rows)[number]
  // Whose move it is: mine first, so nobody has to scan the list for their name.
  const mine = (r: Row) => {
    const turn = STATUSES[r.status].turn
    return turn === 'maker' ? me.isMaker && (r.maker_id === me.id || (!r.maker_id && r.strategist_id !== me.id)) : turn === 'lead' ? r.lead_id === me.id : turn === 'strategist' && r.strategist_id === me.id
  }
  const open = list.rows.filter(r => r.status !== 'done')
  const groups = [
    { title: 'Waiting on you', rows: open.filter(mine) },
    { title: 'Waiting on someone else', rows: open.filter(r => !mine(r)) },
    { title: 'Done', rows: list.rows.filter(r => r.status === 'done') },
  ].filter(g => g.rows.length)
  const today = easternToday()
  const ready = brands.filter(b => b.readiness.ready).length

  const row = (r: Row) => {
    const st = STATUSES[r.status], total = r.ad_count ?? 0
    const inBrief = r.status === 'brief' || r.status === 'brief_review'
    const [done, of, what] = inBrief ? [r.conceptsApproved, r.concepts, 'concepts approved'] : [r.approved, total, 'ads approved']
    const who = st.turn === 'strategist' ? people.names[r.strategist_id ?? ''] : st.turn === 'maker' ? people.names[r.maker_id ?? ''] : st.turn === 'lead' ? people.names[r.lead_id ?? ''] : null
    const late = r.due_date && r.status !== 'done' && r.due_date < today
    return (
      <Link key={r.id} href={`/requests/${r.id}`} className={s.req}>
        <span><b>{r.brand.name}</b><br /><span className={s.mu}>{r.title || 'No name yet'}</span></span>
        <span className={s.col} style={{ gap: 5 }}><span><b>{st.label}</b>{st.turn && st.turn !== 'client' && <span className={s.mu}>{`, ${who ?? 'nobody picked yet'}`}</span>}</span>
          {r.status !== 'draft' && of > 0 && <><span className={s.bar} aria-hidden><i style={{ width: `${Math.round((done / of) * 100)}%` }} /></span><span className={`${s.mu} ${s.sm}`}>{done} of {of} {what}</span></>}</span>
        <span className={late ? s.bad : s.mu}>{r.due_date ? `${late ? 'Late: ' : 'By '}${day(r.due_date)}` : ''}</span>
      </Link>
    )
  }
  return (
    <div className={s.page}>
      <div className={s.spread}><h1>Requests</h1><NewRequest brands={brands.map(b => ({ id: b.id, name: b.name, ready: b.readiness.ready }))} /></div>
      <p className={s.mu}>{ready} of {brands.length} brands have everything we need to make ads. <Link className={s.link} href="/requests/brands">See what’s missing</Link></p>
      {groups.map(g => <section key={g.title} className={s.list}><h2>{g.title}</h2>{g.rows.map(row)}</section>)}
      {!list.rows.length && <div className="card"><b>No requests yet</b><p className={s.mu}>Choose a brand above to ask for the first ads.</p></div>}
    </div>
  )
}
