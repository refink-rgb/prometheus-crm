import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/brand-docs'
import { canReview, canReviewAds, requestPeople, requestUser } from '@/lib/requests/access'
import { loadBrandReadiness, loadBrandSetup, loadRequest } from '@/lib/requests/server'
import { mustHave } from '@/lib/requests/readiness'
import { approvedRound, describeAds, roundLabel, STATUSES } from '@/lib/requests/model'
import { loadRules } from '@/lib/requests/rules'
import { listClients } from '@/lib/requests/client-access'
import RequestForm from '@/components/requests/RequestForm'
import Brief from '@/components/requests/Brief'
import Ads from '@/components/requests/Ads'
import FinalAds from '@/components/requests/FinalAds'
import ClientAccess from '@/components/requests/ClientAccess'
import Rules from '@/components/requests/Rules'
import PersonPicker from '@/components/requests/PersonPicker'
import MissingTables from '@/components/requests/MissingTables'
import SentRequest from '@/components/requests/SentRequest'
import s from '@/components/requests/requests.module.css'

export const metadata = { title: 'Request' }

export default async function RequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string }> }) {
  const [{ id }, { step }] = await Promise.all([params, searchParams])
  const me = await requestUser()
  if (!me || !isUuid(id)) notFound()
  const db = await createClient()
  const { missing, detail } = await loadRequest(db, id)
  if (missing) return <div className={s.page}><h1>Request</h1><MissingTables /></div>
  if (!detail) notFound()
  const { request, answers, snapshot, concepts, ads, comments, questions } = detail
  const crumbs = <div className={s.crumbs}><Link href="/requests">Requests</Link> / {request.brand.name}</div>

  if (request.status === 'draft') {
    const [[ready], setup] = await Promise.all([loadBrandReadiness(db, request.brand_id), loadBrandSetup(db, request.brand_id)])
    if (!ready) notFound()
    return (
      <div className={s.page}>
        {crumbs}
        <h1>New request for {request.brand.name}</h1>
        <RequestForm requestId={id} brand={request.brand} initial={answers} initialTitle={request.title} readiness={ready.readiness} gaps={mustHave(ready.readiness)} options={setup.options} products={setup.products} competitors={setup.competitors} canOpenBrand={me.isMaker} people={(await requestPeople()).all} />
      </div>
    )
  }

  const { status, current_round: current } = request
  const pastBrief = status !== 'brief' && status !== 'brief_review'
  const withClient = status === 'client_review'
  // Order asked for by Roberto: Request, Brief, QA report, then the ads.
  // A round the strategist hasn't been sent yet is still listed, so they can see it is coming.
  const tabs: { key: string; label: string; on: boolean; done: boolean }[] = [
    { key: 'request', label: 'Request', on: true, done: true },
    { key: 'brief', label: 'Brief', on: status !== 'brief' || me.isMaker || concepts.some(c => c.review), done: pastBrief },
    ...Array.from({ length: pastBrief ? current : 1 }, (_, i) => i + 1).map(r => ({ key: `r${r}`, label: roundLabel(r), on: pastBrief, done: pastBrief && (r < current || withClient || status === 'done') })),
    { key: 'final', label: 'Final ads', on: ads.some(a => { const r = approvedRound(a); return !!r && (r.round < current || withClient || status === 'done') }), done: status === 'done' },
  ]
  const now = status === 'done' || withClient ? 'final' : pastBrief ? `r${current}` : 'brief'
  const open = tabs.find(t => t.key === step && t.on)?.key ?? tabs.find(t => t.key === now && t.on)?.key ?? 'request'

  const people = await requestPeople()
  const turn = STATUSES[status].turn
  const reviewer = canReview(me, request)
  const stage = status === 'lead_review' && request.lead_id === me.id ? 'lead' as const : status === 'ads_review' && canReviewAds(me, request) ? 'strategist' as const : null
  const yours = turn === 'maker' ? me.isMaker && (!request.maker_id || request.maker_id === me.id) : !!stage || (status === 'brief_review' && reviewer)
  const who = turn === 'client' ? 'the client' : turn === 'lead' ? people.names[request.lead_id ?? ''] ?? 'the client lead' : turn === 'strategist' ? people.names[request.strategist_id ?? ''] ?? 'the strategist' : people.names[request.maker_id ?? ''] ?? 'whoever makes the ads'
  const said = open === 'brief' || /^r\d+$/.test(open) ? await loadRules(db, request.brand_id, id) : { rules: [], past: [] }

  const clients = withClient ? await listClients().then(l => l.filter(c => c.brandIds.includes(request.brand_id)).map(({ id, name, email }) => ({ id, name, email })), () => []) : []

  return (
    <div className={s.page}>
      {crumbs}
      <div className={s.spread}>
        <div><h1>{request.title}</h1><p className={s.mu}>{describeAds(request.ad_count, answers.versions, request.sizes.length)}{request.due_date ? ` Needed by ${new Date(`${request.due_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}.` : ''}</p></div>
        <div className={s.rowx}><span className={s.mu}>Asked for by {people.names[request.strategist_id ?? ''] ?? 'someone who left'}. Ads made by</span><PersonPicker kind="maker" requestId={id} value={request.maker_id} people={people.makers} />
          <span className={s.mu}>Client lead</span><PersonPicker kind="lead" requestId={id} value={request.lead_id} people={people.all.filter(p => p.id === request.lead_id || (p.id !== request.maker_id && p.id !== request.strategist_id))} /></div>
      </div>
      <nav aria-label="Steps of this request"><ol className={s.steps}>{tabs.map(t => <li key={t.key}>{t.on
        ? <Link href={`/requests/${id}?step=${t.key}`} className={s.step} aria-current={open === t.key ? 'page' : undefined}>{t.done && <span className={s.good} aria-label="Done">✓</span>}{t.label}</Link>
        : <span className={`${s.step} ${s.stepOff}`} aria-disabled="true">{t.label}</span>}</li>)}</ol></nav>
      <p className={`${s.box} ${status === 'done' ? s.boxGood : ''}`} role="status">{status === 'done' ? <><b>The client approved all the ads{request.client_approved_by ? ` (${request.client_approved_by})` : ''}.</b> Download them from Final ads.</> : yours ? <><b>Your turn.</b> {STATUSES[status].next}.</> : <><b>Waiting on {who}.</b> {STATUSES[status].next}.</>}</p>
      {withClient && <section className={`card ${s.col16}`}><p>The client sees these ads on their dashboard when they sign in. We don’t email them, so let them know. <Link className={s.link} href={`/client/${id}`}>See what the client sees</Link></p><ClientAccess brandId={request.brand_id} brand={request.brand.name} people={clients} /></section>}

      {/* key: each step starts fresh, and so does the same step after the job moves on. */}
      {open === 'request' && <SentRequest request={request} answers={answers} snapshot={snapshot} />}
      {open === 'brief' && <Brief key={status} requestId={id} makerId={request.maker_id ?? me.id} status={status} concepts={concepts} comments={comments} questions={questions} said={said} canEdit={me.isMaker} canReview={reviewer}
        photos={(snapshot?.products ?? []).flatMap(p => p.photos.map((url, i) => ({ url, name: `${p.name}, photo ${i + 1}` })))} />}
      {/^r\d+$/.test(open) && <div className={s.withRules}><Ads key={`${open}${status}`} requestId={id} round={Number(open.slice(1))} live={Number(open.slice(1)) === current} status={status} sizes={request.sizes} prefix={request.file_prefix ?? 'Ads'} ads={ads} concepts={concepts} products={snapshot?.products ?? []} comments={comments} canEdit={me.isMaker && request.lead_id !== me.id} stage={stage} leadPassedAt={request.lead_passed_at} makerId={request.maker_id ?? me.id} /><aside><Rules {...said} /></aside></div>}
      {open === 'final' && <FinalAds ads={ads} concepts={concepts} sizes={request.sizes} prefix={request.file_prefix ?? 'Ads'} approved={status === 'done'} />}
    </div>
  )
}
