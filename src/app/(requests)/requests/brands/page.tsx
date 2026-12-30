import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requestPeople, requestUser } from '@/lib/requests/access'
import { loadBrandReadiness } from '@/lib/requests/server'
import { inSentence } from '@/lib/requests/model'
import { listClients } from '@/lib/requests/client-access'
import ClientAccess from '@/components/requests/ClientAccess'
import BrandChecklist from '@/components/requests/BrandChecklist'
import s from '@/components/requests/requests.module.css'

export const metadata = { title: 'Brand checklist' }

export default async function BrandReadinessPage() {
  const me = await requestUser()
  if (!me) notFound()
  const [brands, people, clients] = await Promise.all([
    loadBrandReadiness(await createClient()), requestPeople(),
    listClients().catch(e => { console.error('[requests] client list:', e); return [] }),
  ])
  const need = (b: (typeof brands)[number]) => b.readiness.missing.filter(i => i.required)
  // Closest to ready first: those are the quickest to finish.
  const groups = [
    { title: 'Not ready', rows: brands.filter(b => !b.readiness.ready).sort((a, b) => need(a).length - need(b).length || a.name.localeCompare(b.name)) },
    { title: 'Ready', rows: brands.filter(b => b.readiness.ready) },
  ].filter(g => g.rows.length)
  return (
    <div className={`${s.page} ${s.narrow}`}>
      <div className={s.crumbs}><Link href="/requests">Requests</Link> / Brands</div>
      <h1>Which brands are ready for ads?</h1>
      <p className={s.mu}>A brand is ready when we have its guidelines, brand DNA, logo and product photos. No request can start before that. {brands.filter(b => b.readiness.ready).length} of {brands.length} are.</p>
      {groups.map(g => <section key={g.title} className={s.list}><h2>{g.title} ({g.rows.length})</h2>
        {g.rows.map(b => <details key={b.id} className={s.readyRow}>
          <summary><b>{b.name}</b><span className={b.readiness.ready ? s.good : s.mu}>{b.readiness.ready ? '✓ Ready' : `Missing: ${need(b).map(i => inSentence(i.label)).join(', ')}`}</span></summary>
          <div><BrandChecklist brandId={b.id} readiness={b.readiness} canOpenBrand={me.isMaker} people={people.all} />
            <ClientAccess brandId={b.id} brand={b.name} people={clients.filter(c => c.brandIds.includes(b.id)).map(({ id, name, email }) => ({ id, name, email }))} /></div>
        </details>)}</section>)}
    </div>
  )
}
