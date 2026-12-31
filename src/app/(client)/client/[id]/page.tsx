import Link from 'next/link'
import { notFound } from 'next/navigation'
import { isUuid } from '@/lib/brand-docs'
import { createServiceClient } from '@/lib/supabase/service'
import { requestUser } from '@/lib/requests/access'
import { clientUser } from '@/lib/requests/client-access'
import { clientStep, clientView } from '@/lib/requests/client'
import { loadRequest } from '@/lib/requests/server'
import { loadRules } from '@/lib/requests/rules'
import { adCode } from '@/lib/requests/model'
import ClientAds from '@/components/requests/ClientAds'
import ClientTrack from '@/components/requests/ClientTrack'
import s from '@/components/requests/requests.module.css'

export const metadata = { title: 'Your ads' }

export default async function ClientReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const [client, staff] = await Promise.all([clientUser(), requestUser()])
  if (!isUuid(id) || (!client && !staff)) notFound()
  const db = createServiceClient()
  const { detail } = await loadRequest(db, id)
  // The same answer whether it doesn't exist or belongs to someone else.
  if (!detail || detail.request.status === 'draft' || (client && !client.brandIds.includes(detail.request.brand_id))) notFound()
  const view = clientView(detail), open = view.status === 'client_review'
  const rules = open ? (await loadRules(db, detail.request.brand_id)).rules : []
  const asked = view.ads.flatMap(a => a.asked)
  return (
    <div className={s.page}>
      {client ? <div className={s.crumbs}><Link href="/client">Your ads</Link> / {view.title}</div>
        : <p className={s.box}><b>This is what the client sees.</b> Only they can approve or ask for changes. <Link className={s.link} href={`/requests/${id}`}>Back to the request</Link></p>}
      <h1>{view.title}</h1>
      {open ? <>
        {(rules.length > 0 || asked.length > 0) && <div className={rules.length && asked.length ? s.two : s.col16}>
          {rules.length > 0 && <section className={s.box}><h3>Your rules we followed</h3><ul>{rules.map(r => <li key={r.id}>{r.rule}</li>)}</ul></section>}
          {asked.length > 0 && <section className={s.box}><h3>What you asked for last time</h3><ul>{asked.map((a, i) => <li key={i}><b>Ad {adCode(a.code.n, a.code.version)}:</b> <span className={s.pre}>{a.body}</span>{a.reply && <p className={`${s.pre} ${s.reply}`}><b>Our reply:</b> {a.reply}</p>}</li>)}</ul></section>}
        </div>}
        <p>Look through the {view.ads.length} ad{view.ads.length === 1 ? '' : 's'}. To ask for a change, write it beside the ad. Click a picture to drop a pin on the exact spot. If you’re happy with everything, approve them all at once at the bottom.</p>
      </> : <><ClientTrack step={clientStep(view.status)} />
        {view.status === 'done' ? <p className={`${s.box} ${s.boxGood}`} role="status"><b>Approved{view.approvedBy ? ` by ${view.approvedBy}` : ''}.</b> Thank you. We’ll take it from here.</p>
          : <p className={s.box} role="status">{view.round > 1 && view.status === 'making' ? <><b>We’re making changes.</b> The ads come back here for your review when they’re ready.</> : <><b>We’re working on these.</b> They show up here when they’re ready for your review.</>}</p>}</>}
      {/* key: a new batch starts with empty notes. */}
      {view.ads.length > 0 && <ClientAds key={view.ads.map(a => a.roundId).join() + view.status} id={id} view={view} readOnly={!client} />}
    </div>
  )
}
