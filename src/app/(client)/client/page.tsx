import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { clientUser } from '@/lib/requests/client-access'
import { clientJobs } from '@/lib/requests/client'
import { loadRequests } from '@/lib/requests/server'
import ClientTrack from '@/components/requests/ClientTrack'
import s from '@/components/requests/requests.module.css'

export const metadata = { title: 'Your ads' }

export default async function ClientDashboard() {
  const me = await clientUser()
  if (!me) redirect('/requests')
  const list = me.brandIds.length ? await loadRequests(createServiceClient(), me.brandIds) : { missing: true as const }
  const jobs = list.missing ? [] : clientJobs(list.rows)
  const groups = [
    { title: 'Ready for your review', rows: jobs.filter(j => j.yours) },
    { title: 'In progress', rows: jobs.filter(j => !j.yours && j.step < 4) },
    { title: 'Approved', rows: jobs.filter(j => j.step === 4) },
  ].filter(g => g.rows.length)
  return (
    <div className={`${s.page} ${s.narrow}`}>
      <h1>Your ads</h1>
      {!jobs.length && <div className="card"><b>Nothing here yet</b><p className={s.mu}>Your ads show up here as soon as we start on them.</p></div>}
      {groups.map(g => <section key={g.title} className={s.list}><h2>{g.title}</h2>{g.rows.map(j => (
        <article key={j.id} className={`card ${s.col16}`}>
          <div className={s.spread}><div><h3>{j.title}</h3><p className={s.mu}>{me.brandIds.length > 1 ? `${j.brand}. ` : ''}{j.ads} ad{j.ads === 1 ? '' : 's'}</p></div>
            {j.yours ? <Link className="btn-primary" href={`/client/${j.id}`}>Review the ads</Link> : j.step === 4 && <Link className="btn-secondary" href={`/client/${j.id}`}>See the ads</Link>}</div>
          <ClientTrack step={j.step} />
        </article>))}</section>)}
    </div>
  )
}
