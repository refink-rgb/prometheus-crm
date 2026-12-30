import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/brand-docs'
import { canReview, requestPeople, requestUser } from '@/lib/requests/access'
import { loadBrandReadiness, loadBrandSetup, loadRequest } from '@/lib/requests/server'
import { gapsToDecide } from '@/lib/requests/readiness'
import { describeAds, roundLabel, STATUSES } from '@/lib/requests/model'
import { RULES_FOR } from '@/lib/brands/profile'
import RequestForm from '@/components/requests/RequestForm'
import Brief from '@/components/requests/Brief'
import Ads from '@/components/requests/Ads'
import FinalAds from '@/components/requests/FinalAds'
import MakerPicker from '@/components/requests/MakerPicker'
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
        <RequestForm requestId={id} brand={request.brand} initial={answers} initialTitle={request.title} readiness={ready.readiness} gaps={gapsToDecide(ready.readiness)} options={setup.options} products={setup.products} canOpenBrand={me.isMaker} />
      </div>
    )
  }

  const { status, current_round: current } = request
  const pastBrief = status === 'making' || status === 'ads_review' || status === 'done'
  // Order asked for by Roberto: Request, Brief, QA report, then the ads.
  // A round the strategist hasn't been sent yet is still listed, so they can see it is coming.
  const tabs: { key: string; label: string; on: boolean; done: boolean }[] = [
    { key: 'request', label: 'Request', on: true, done: true },
    { key: 'brief', label: 'Brief', on: status !== 'brief' || me.isMaker || concepts.some(c => c.review), done: pastBrief },
    ...Array.from({ length: pastBrief ? current : 1 }, (_, i) => i + 1).map(r => ({ key: `r${r}`, label: roundLabel(r), on: pastBrief, done: pastBrief && (r < current || status === 'done') })),
    { key: 'final', label: 'Final ads', on: ads.some(a => a.rounds.some(r => r.review === 'ok' && (r.round < current || status === 'done'))), done: status === 'done' },
  ]
  const now = status === 'done' ? 'final' : status === 'making' || status === 'ads_review' ? `r${current}` : 'brief'
  const open = tabs.find(t => t.key === step && t.on)?.key ?? tabs.find(t => t.key === now && t.on)?.key ?? 'request'

  const people = await requestPeople()
  const turn = STATUSES[status].turn
  const reviewer = canReview(me, request)
  const yours = turn === 'maker' ? me.isMaker : turn === 'strategist' && reviewer
  const who = turn === 'strategist' ? people.names[request.strategist_id ?? ''] ?? 'the strategist' : people.names[request.maker_id ?? ''] ?? 'whoever makes the ads'
  const rules = open === 'brief' || open === 'request'
    ? (await db.from('client_rules').select('rule').eq('brand_id', request.brand_id).eq('status', 'active').in('area', RULES_FOR.creatives.filter(a => a !== 'video')).order('created_at')).data?.map(r => r.rule as string) ?? []
    : []

  return (
    <div className={s.page}>
      {crumbs}
      <div className={s.spread}>
        <div><h1>{request.title}</h1><p className={s.mu}>{describeAds(request.ad_count, request.sizes.length)}{request.due_date ? ` Needed by ${new Date(`${request.due_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}.` : ''}</p></div>
        <div className={s.rowx}><span className={s.mu}>Asked for by {people.names[request.strategist_id ?? ''] ?? 'someone who left'}. Ads made by</span><MakerPicker requestId={id} value={request.maker_id} people={people.makers} /></div>
      </div>
      <nav aria-label="Steps of this request"><ol className={s.steps}>{tabs.map(t => <li key={t.key}>{t.on
        ? <Link href={`/requests/${id}?step=${t.key}`} className={s.step} aria-current={open === t.key ? 'page' : undefined}>{t.done && <span className={s.good} aria-label="Done">✓</span>}{t.label}</Link>
        : <span className={`${s.step} ${s.stepOff}`} aria-disabled="true">{t.label}</span>}</li>)}</ol></nav>
      <p className={`${s.box} ${status === 'done' ? s.boxGood : ''}`} role="status">{status === 'done' ? <><b>All the ads are approved.</b> Download them from Final ads.</> : yours ? <><b>Your turn.</b> {STATUSES[status].next}.</> : <><b>Waiting on {who}.</b> {STATUSES[status].next}.</>}</p>

      {/* key: each step starts fresh, and so does the same step after the job moves on. */}
      {open === 'request' && <SentRequest request={request} answers={answers} snapshot={snapshot} />}
      {open === 'brief' && <Brief key={status} requestId={id} status={status} concepts={concepts} comments={comments} questions={questions} rules={rules} canEdit={me.isMaker} canReview={reviewer}
        photos={(snapshot?.products ?? []).flatMap(p => p.photos.map((url, i) => ({ url, name: `${p.name}, photo ${i + 1}` })))} />}
      {/^r\d+$/.test(open) && <Ads key={`${open}${status}`} requestId={id} round={Number(open.slice(1))} live={Number(open.slice(1)) === current} status={status} sizes={request.sizes} prefix={request.file_prefix ?? 'Ads'} ads={ads} concepts={concepts} products={snapshot?.products ?? []} comments={comments} canEdit={me.isMaker} canReview={reviewer} />}
      {open === 'final' && <FinalAds ads={ads} concepts={concepts} sizes={request.sizes} prefix={request.file_prefix ?? 'Ads'} />}
    </div>
  )
}
