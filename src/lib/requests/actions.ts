'use server'
// Everything Requests can change. Each action checks who is asking, what step
// the job is on, and the input, because all three arrive from the browser.
//
// A step moves on with one guarded update (.eq('status', …)) made LAST, after
// the rows it needs exist. Those rows are created with "ignore duplicates", so
// a double click or a retry after a dropped connection does no harm.

import { revalidatePath } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { createNotifications } from '@/lib/notifications'
import { BRAND_DOC_BUCKET, BRAND_DOC_TYPES, MAX_BRAND_DOC_BYTES, brandDocPath, isUuid, safeDocName } from '@/lib/brand-docs'
import { canReview, requestUser, type RequestUser } from './access'
import { isMissingTable, loadBrandReadiness, loadBrandSetup, loadRequest, publicUrl, REQUEST_BUCKET, toProduct, type RequestDetail } from './server'
import { gapsToDecide } from './readiness'
import { readStore, type StoreProduct } from './store'
import {
  approvedRound, conceptMissing, conceptPlan, filePrefix, inSentence, isSize, LAYOUTS, MIN_AUDIENCE_WORDS, MIN_TONE_WORDS, readAnswers, readChecks,
  readPhotos, readPoints, requestMissing, REQUESTS_MIGRATION, reviewMissing, roundOf, roundReady, adCode, safeUrl, words,
  type Answers, type BrandOption, type Layout, type Point, type Product, type Snapshot, type Status,
} from './model'

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string }
type Fail = { ok: false; error: string }
type Db = SupabaseClient
type DbError = { code?: string; message: string } | null

const no = (error: string): Fail => ({ ok: false, error })
const NOT_ALLOWED = no('You don’t have access to do that.')
const MOVED = no('This request has moved on since you opened it. Reload the page.')
const failed = (e: DbError, what: string): Fail => {
  if (isMissingTable(e)) return no(`Requests needs its database tables. Run ${REQUESTS_MIGRATION} in the Supabase SQL editor.`)
  if (e) console.error('[requests]', what, e.message)
  return no(`${what} Try again in a moment.`)
}
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const now = () => new Date().toISOString()
const refresh = (id: string) => { revalidatePath('/requests'); revalidatePath(`/requests/${id}`) }

async function begin(): Promise<{ me: RequestUser; db: Db } | null> {
  const me = await requestUser()
  return me ? { me, db: await createClient() } : null
}

/** The request, if this person may act on it at this step. */
async function open(id: string, status: Status, who: 'maker' | 'reviewer'): Promise<{ me: RequestUser; db: Db; d: RequestDetail } | Fail> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id)) return no('That request no longer exists.')
  const { detail } = await loadRequest(s.db, id)
  if (!detail) return no('That request no longer exists.')
  if (who === 'maker' && !s.me.isMaker) return no('Only the person making the ads can change this.')
  if (who === 'reviewer' && !canReview(s.me, detail.request)) return no('Only a strategist can review this request.')
  if (detail.request.status !== status) return MOVED
  return { ...s, d: detail }
}
const isFail = (x: object): x is Fail => 'ok' in x && x.ok === false

/** Moves a request on only if nobody else already has. */
async function moveOn(db: Db, id: string, from: Status, patch: Record<string, unknown>): Promise<Fail | null> {
  const { data, error } = await db.from('creative_requests').update({ ...patch, updated_at: now() }).eq('id', id).eq('status', from).select('id')
  if (error) return error.code === '23505' ? no('Another request just took that file name. Send it again.') : failed(error, 'Could not send it.')
  return data?.length ? null : MOVED
}

async function tell(me: RequestUser, to: string | null, d: RequestDetail, title: string) {
  if (!to || to === me.id) return
  await createNotifications([{ recipient_id: to, actor_id: me.id, actor_label: me.name, type: 'assigned', brand_id: d.request.brand_id, title, body: d.request.title || d.request.brand.name, link: `/requests/${d.request.id}` }])
}

// ── the request form ─────────────────────────────────────────────────────

export async function createRequest(brandId: string): Promise<Result<{ id: string }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand.')
  const { data, error } = await s.db.from('creative_requests').insert({ brand_id: brandId, strategist_id: s.me.id }).select('id').single()
  if (error || !data) return failed(error, 'Could not start the request.')
  refresh(data.id)
  return { ok: true, id: data.id }
}

export async function saveDraft(id: string, title: string, raw: Answers): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id)) return MOVED
  const { data, error } = await s.db.from('creative_requests')
    .update({ answers: readAnswers(raw), title: str(title, 200), updated_at: now() }).eq('id', id).eq('status', 'draft').select('id')
  if (error) return failed(error, 'Not saved.')
  return data?.length ? { ok: true } : MOVED
}

export async function deleteDraft(id: string): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id)) return MOVED
  const { data: row } = await s.db.from('creative_requests').select('strategist_id').eq('id', id).maybeSingle()
  if (row?.strategist_id && row.strategist_id !== s.me.id) return no('Only the person who started this draft can delete it.')
  const { data, error } = await s.db.from('creative_requests').delete().eq('id', id).eq('status', 'draft').select('id')
  if (error) return failed(error, 'Could not delete it.')
  if (!data?.length) return MOVED
  revalidatePath('/requests')
  return { ok: true }
}

export async function addBrandOption(brandId: string, kind: 'audience' | 'tone', name: string, body: string): Promise<Result<{ option: BrandOption }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId) || (kind !== 'audience' && kind !== 'tone')) return no('Choose a brand first.')
  const n = str(name, 120), b = str(body, 4000), min = kind === 'audience' ? MIN_AUDIENCE_WORDS : MIN_TONE_WORDS
  if (!n) return no('Give it a short name.')
  if (words(b) < min) return no(`Write at least ${min} words. This has ${words(b)}.`)
  const { data, error } = await s.db.from('brand_request_options').insert({ brand_id: brandId, kind, name: n, body: b, created_by: s.me.id }).select('id, kind, name, body').single()
  if (error || !data) return failed(error, 'Could not save it.')
  return { ok: true, option: data as BrandOption }
}

export async function loadStoreProducts(brandId: string): Promise<Result<{ products: StoreProduct[] }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand first.')
  const { data } = await s.db.from('brands').select('website').eq('id', brandId).maybeSingle()
  const products = data?.website ? await readStore(data.website) : null
  return products ? { ok: true, products } : no('We couldn’t read this brand’s store. Add the product by hand.')
}

export async function addProduct(brandId: string, input: { name: string; url?: string; price?: string | null; photos?: string[]; features?: string[] }): Promise<Result<{ product: Product }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand first.')
  const name = str(input?.name, 200)
  if (!name) return no('Write the product’s name.')
  const { data, error } = await s.db.from('brand_products').insert({
    brand_id: brandId, name, url: safeUrl(input.url) || null, price: str(input.price, 40) || null,
    photos: readPhotos(input.photos), points: readPoints((input.features ?? []).map(feature => ({ feature, benefit: '' }))), created_by: s.me.id,
  }).select('*').single()
  if (error?.code === '23505') {
    // Someone added it already: use theirs, with the selling points they wrote.
    const { products } = await loadBrandSetup(s.db, brandId)
    const mine = products.find(p => p.name.trim().toLowerCase() === name.toLowerCase())
    if (mine) return { ok: true, product: mine }
  }
  if (error || !data) return failed(error, 'Could not add the product.')
  return { ok: true, product: toProduct(data) }
}

export async function saveProduct(productId: string, input: { photos: string[]; points: Point[] }): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(productId)) return no('That product no longer exists.')
  const { data, error } = await s.db.from('brand_products').update({ photos: readPhotos(input?.photos), points: readPoints(input?.points), updated_at: now() }).eq('id', productId).select('id')
  if (error) return failed(error, 'Product not saved.')
  return data?.length ? { ok: true } : no('That product no longer exists.')
}

/** Everything the form needs to know about a brand, read fresh so an upload in another tab counts. */
async function formContext(db: Db, brandId: string) {
  const [[ready], setup] = await Promise.all([loadBrandReadiness(db, brandId), loadBrandSetup(db, brandId)])
  return { gaps: ready ? gapsToDecide(ready.readiness) : [], ...setup }
}

export async function sendRequest(id: string): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id)) return MOVED
  const { detail } = await loadRequest(s.db, id)
  if (!detail || detail.request.status !== 'draft') return MOVED
  const { request, answers } = detail
  const ctx = await formContext(s.db, request.brand_id)
  const missing = requestMissing(answers, ctx)
  if (missing.length) return no(missing.length === 1 ? `${missing[0].text}.` : `${missing.length} things are still missing. First: ${inSentence(missing[0].text)}.`)

  const products = answers.productIds.map(p => ctx.products.find(x => x.id === p)).filter((p): p is Product => !!p)
  const snapshot: Snapshot = {
    audience: ctx.options.find(o => o.id === answers.audienceId) ?? null,
    tone: ctx.options.find(o => o.id === answers.toneId) ?? null,
    products,
    waiting: ctx.gaps.filter(g => answers.missing[g.key] === 'get').map(g => g.label),
  }

  // The brief starts with one concept per idea, so the maker never opens a blank page.
  const ideas = [
    ...answers.picks.map(p => ({ name: p.label, ref: p.image, keep: p.keep })),
    ...answers.ideas.map(i => ({ name: '', ref: i.image, keep: [i.desc.trim(), i.link.trim()].filter(Boolean).join('\n') })),
  ]
  const plan = conceptPlan(answers.ads!)
  const { error } = await s.db.from('creative_request_concepts').upsert(plan.map((c, i) => {
    const idea = ideas[i], product = products[i % products.length]
    return { request_id: id, n: c.n, versions: c.versions, reference_url: idea?.ref || null, reference_label: idea?.name ?? '', take: idea?.keep ?? '', photo_url: product.photos[0] ?? null }
  }), { onConflict: 'request_id,n', ignoreDuplicates: true })
  if (error) return failed(error, 'Could not send the request.')

  const base = filePrefix(request.brand.name, products[0].name)
  const { data: taken } = await s.db.from('creative_requests').select('file_prefix').ilike('file_prefix', `${base.replace(/_/g, '\\_')}%`)
  const used = new Set((taken ?? []).map(t => String(t.file_prefix).toLowerCase()))
  let prefix = base
  for (let i = 2; used.has(prefix.toLowerCase()); i++) prefix = `${base}${i}`

  const bad = await moveOn(s.db, id, 'draft', {
    status: 'brief', snapshot, ad_count: answers.ads, sizes: answers.sizes, due_date: answers.due, file_prefix: prefix, sent_at: now(),
    title: request.title.trim() || `${products[0].name}${answers.theme.trim() ? `, ${answers.theme.trim()}` : ''}`.slice(0, 200),
  })
  if (bad) return bad
  await tell(s.me, request.maker_id, detail, 'A creative request is ready for its brief')
  refresh(id)
  return { ok: true }
}

export async function setMaker(id: string, makerId: string | null): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id) || (makerId !== null && !isUuid(makerId))) return no('Choose someone from the list.')
  if (makerId) {
    const { data } = await s.db.from('profiles').select('can_edit').eq('id', makerId).maybeSingle()
    if (!data?.can_edit) return no('That person can’t make ads in Prometheus.')
  }
  const { data, error } = await s.db.from('creative_requests').update({ maker_id: makerId, updated_at: now() }).eq('id', id).select('id')
  if (error || !data?.length) return failed(error, 'Could not save who makes the ads.')
  const { detail } = await loadRequest(s.db, id)
  if (detail) await tell(s.me, makerId, detail, 'You’re making the ads for a request')
  refresh(id)
  return { ok: true }
}

// ── the brief ────────────────────────────────────────────────────────────

const CONCEPT_TEXT = { name: 200, why: 2000, reference_label: 200, take: 2000, change: 2000, notes: 2000, headline_a: 300, headline_b: 300, small_text: 500, button: 60 } as const
export type ConceptPatch = Partial<Record<keyof typeof CONCEPT_TEXT | 'reference_url' | 'photo_url' | 'layout', string>>

export async function saveConcept(requestId: string, conceptId: string, patch: ConceptPatch): Promise<Result> {
  const r = await open(requestId, 'brief', 'maker')
  if (isFail(r)) return r
  const c = r.d.concepts.find(x => x.id === conceptId)
  if (!c) return no('That concept no longer exists.')
  if (c.review === 'ok') return no('This concept is already approved, so it can’t change.')
  const update: Record<string, unknown> = { updated_at: now() }
  for (const [k, max] of Object.entries(CONCEPT_TEXT)) {
    const v = patch[k as keyof typeof CONCEPT_TEXT]
    if (typeof v === 'string') update[k] = v.slice(0, max)
  }
  if (patch.reference_url !== undefined) update.reference_url = safeUrl(patch.reference_url) || null
  if (patch.photo_url !== undefined) update.photo_url = safeUrl(patch.photo_url) || null
  if (LAYOUTS.some(l => l.id === patch.layout)) update.layout = patch.layout as Layout
  const { error } = await r.db.from('creative_request_concepts').update(update).eq('id', conceptId).eq('request_id', requestId)
  if (error) return failed(error, 'Not saved.')
  refresh(requestId)
  return { ok: true }
}

export async function addQuestion(requestId: string, question: string): Promise<Result> {
  const r = await open(requestId, 'brief', 'maker')
  if (isFail(r)) return r
  const q = str(question, 1000)
  if (!q) return no('Write the question first.')
  const { error } = await r.db.from('creative_request_questions').insert({ request_id: requestId, question: q })
  if (error) return failed(error, 'Could not add the question.')
  refresh(requestId)
  return { ok: true }
}

export async function removeQuestion(requestId: string, questionId: string): Promise<Result> {
  const r = await open(requestId, 'brief', 'maker')
  if (isFail(r)) return r
  if (!isUuid(questionId)) return MOVED
  const { error } = await r.db.from('creative_request_questions').delete().eq('id', questionId).eq('request_id', requestId).is('answer', null)
  if (error) return failed(error, 'Could not remove it.')
  refresh(requestId)
  return { ok: true }
}

export async function answerQuestion(requestId: string, questionId: string, answer: string): Promise<Result> {
  const r = await open(requestId, 'brief_review', 'reviewer')
  if (isFail(r)) return r
  if (!isUuid(questionId)) return MOVED
  const a = str(answer, 4000)
  const { error } = await r.db.from('creative_request_questions').update({ answer: a || null, answered_by: a ? r.me.name : null }).eq('id', questionId).eq('request_id', requestId)
  if (error) return failed(error, 'Your answer wasn’t saved.')
  refresh(requestId)
  return { ok: true }
}

export async function sendBrief(requestId: string): Promise<Result> {
  const r = await open(requestId, 'brief', 'maker')
  if (isFail(r)) return r
  const todo = r.d.concepts.flatMap(c => { const m = conceptMissing(c); return m.length ? [`Concept ${c.n} still needs ${m.join(', ')}.`] : [] })
  if (todo.length) return no(todo.length === 1 ? todo[0] : `${todo.length} concepts aren’t finished. ${todo[0]}`)
  // Approved concepts stay approved; the ones sent back are up for review again.
  const { error } = await r.db.from('creative_request_concepts').update({ review: null, reviewed_by: null, reviewed_at: null }).eq('request_id', requestId).eq('review', 'fix')
  if (error) return failed(error, 'Could not send the brief.')
  const bad = await moveOn(r.db, requestId, 'brief', { status: 'brief_review', brief_sent_at: now() })
  if (bad) return bad
  await tell(r.me, r.d.request.strategist_id, r.d, 'The brief is ready for you to review')
  refresh(requestId)
  return { ok: true }
}

export async function reviewConcept(requestId: string, conceptId: string, review: 'ok' | 'fix'): Promise<Result> {
  const r = await open(requestId, 'brief_review', 'reviewer')
  if (isFail(r)) return r
  if ((review !== 'ok' && review !== 'fix') || !r.d.concepts.some(c => c.id === conceptId)) return MOVED
  const { error } = await r.db.from('creative_request_concepts').update({ review, reviewed_by: r.me.id, reviewed_at: now() }).eq('id', conceptId).eq('request_id', requestId)
  if (error) return failed(error, 'Your choice wasn’t saved.')
  refresh(requestId)
  return { ok: true }
}

const since = (d: RequestDetail, at: string | null, match: (c: RequestDetail['comments'][number]) => boolean) =>
  d.comments.some(c => match(c) && (!at || new Date(c.created_at) >= new Date(at)))

export async function sendBriefReview(requestId: string): Promise<Result<{ approved: boolean }>> {
  const r = await open(requestId, 'brief_review', 'reviewer')
  if (isFail(r)) return r
  const { d } = r
  const todo = [
    ...d.questions.filter(q => !q.answer).map(q => `Answer “${q.question}”`),
    ...reviewMissing(d.concepts.map(c => ({ label: `concept ${c.n}`, review: c.review, commented: since(d, d.request.brief_sent_at, x => x.concept_id === c.id) }))),
  ]
  if (todo.length) return no(todo.length === 1 ? `${todo[0]}.` : `${todo.length} things are still open. First: ${todo[0]}.`)
  const approved = d.concepts.every(c => c.review === 'ok')
  if (approved) {
    const made = await makeAds(r.db, d)
    if (made) return made
  }
  const bad = await moveOn(r.db, requestId, 'brief_review', approved ? { status: 'making', brief_approved_at: now(), current_round: 1 } : { status: 'brief' })
  if (bad) return bad
  await tell(r.me, d.request.maker_id, d, approved ? 'The brief is approved, so the ads can be made' : 'The brief needs changes')
  refresh(requestId)
  return { ok: true, approved }
}

async function makeAds(db: Db, d: RequestDetail): Promise<Fail | null> {
  const id = d.request.id
  const ads = d.concepts.flatMap(c => c.versions.map(version => ({ request_id: id, concept_id: c.id, version })))
  const a = await db.from('creative_request_ads').upsert(ads, { onConflict: 'concept_id,version', ignoreDuplicates: true })
  if (a.error) return failed(a.error, 'Could not approve the brief.')
  const { data, error } = await db.from('creative_request_ads').select('id').eq('request_id', id)
  if (error || !data) return failed(error, 'Could not approve the brief.')
  const b = await db.from('creative_request_rounds').upsert(data.map(x => ({ request_id: id, ad_id: x.id, round: 1 })), { onConflict: 'ad_id,round', ignoreDuplicates: true })
  return b.error ? failed(b.error, 'Could not approve the brief.') : null
}

// ── the ads ──────────────────────────────────────────────────────────────

const inRound = (d: RequestDetail, roundId: string) => d.ads.flatMap(a => a.rounds).find(x => x.id === roundId && x.round === d.request.current_round)

export async function attachAdFile(requestId: string, roundId: string, size: string, path: string): Promise<Result> {
  const r = await open(requestId, 'making', 'maker')
  if (isFail(r)) return r
  if (!inRound(r.d, roundId)) return MOVED
  if (!isSize(size) || !r.d.request.sizes.includes(size)) return no('That size wasn’t asked for.')
  if (!path.startsWith(`requests/${requestId}/`) || path.includes('..')) return no('That upload does not belong to this request.')
  const { error } = await r.db.from('creative_request_files').upsert({ request_id: requestId, round_id: roundId, size, path, uploaded_by: r.me.id, created_at: now() }, { onConflict: 'round_id,size' })
  if (error) return failed(error, 'The file wasn’t saved.')
  return { ok: true }
}

export async function saveChecks(requestId: string, roundId: string, checks: unknown): Promise<Result> {
  const r = await open(requestId, 'making', 'maker')
  if (isFail(r)) return r
  if (!inRound(r.d, roundId)) return MOVED
  const { error } = await r.db.from('creative_request_rounds').update({ checks: readChecks(checks) }).eq('id', roundId).eq('request_id', requestId)
  if (error) return failed(error, 'The checks weren’t saved.')
  refresh(requestId)
  return { ok: true }
}

export async function sendAds(requestId: string): Promise<Result> {
  const r = await open(requestId, 'making', 'maker')
  if (isFail(r)) return r
  const { request, ads } = r.d
  const current = ads.filter(a => roundOf(a, request.current_round))
  const todo = current.filter(a => !roundReady(roundOf(a, request.current_round)!, request.sizes))
  if (!current.length) return MOVED
  if (todo.length) return no(`${todo.length} ad${todo.length === 1 ? ' still needs' : 's still need'} files or checks. First: ${adCode(todo[0].n, todo[0].version)}.`)
  const bad = await moveOn(r.db, requestId, 'making', { status: 'ads_review', ads_sent_at: now() })
  if (bad) return bad
  await tell(r.me, request.strategist_id, r.d, 'Your ads are ready to review')
  refresh(requestId)
  return { ok: true }
}

export async function reviewAd(requestId: string, roundId: string, review: 'ok' | 'fix'): Promise<Result> {
  const r = await open(requestId, 'ads_review', 'reviewer')
  if (isFail(r)) return r
  if ((review !== 'ok' && review !== 'fix') || !inRound(r.d, roundId)) return MOVED
  const { error } = await r.db.from('creative_request_rounds').update({ review, reviewed_by: r.me.id, reviewed_at: now() }).eq('id', roundId).eq('request_id', requestId)
  if (error) return failed(error, 'Your choice wasn’t saved.')
  refresh(requestId)
  return { ok: true }
}

export async function sendAdsReview(requestId: string): Promise<Result<{ again: number }>> {
  const r = await open(requestId, 'ads_review', 'reviewer')
  if (isFail(r)) return r
  const { d } = r
  const round = d.request.current_round
  const current = d.ads.map(a => ({ a, x: roundOf(a, round) })).filter((v): v is { a: typeof v.a; x: NonNullable<typeof v.x> } => !!v.x)
  const todo = reviewMissing(current.map(({ a, x }) => ({ label: `ad ${adCode(a.n, a.version)}`, review: x.review, commented: since(d, d.request.ads_sent_at, c => c.round_id === x.id) })))
  if (todo.length) return no(todo.length === 1 ? `${todo[0]}.` : `${todo.length} ads are still open. First: ${inSentence(todo[0])}.`)
  const again = current.filter(({ x }) => x.review === 'fix')
  if (again.length) {
    const { error } = await r.db.from('creative_request_rounds').upsert(again.map(({ a }) => ({ request_id: requestId, ad_id: a.id, round: round + 1 })), { onConflict: 'ad_id,round', ignoreDuplicates: true })
    if (error) return failed(error, 'Could not send your review.')
  } else if (!d.ads.every(approvedRound)) return MOVED
  const bad = await moveOn(r.db, requestId, 'ads_review', again.length ? { status: 'making', current_round: round + 1 } : { status: 'done', done_at: now() })
  if (bad) return bad
  await tell(r.me, d.request.maker_id, d, again.length ? `${again.length} ad${again.length === 1 ? ' needs' : 's need'} changes` : 'All the ads are approved')
  refresh(requestId)
  return { ok: true, again: again.length }
}

// ── comments and uploads ─────────────────────────────────────────────────

export async function addComment(requestId: string, about: { conceptId?: string; roundId?: string }, body: string): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(requestId)) return MOVED
  const text = str(body, 4000)
  if (!text) return no('Write a comment first.')
  // Checked against this request, so a comment can't be pinned to somebody else's ad.
  for (const [table, id] of [['creative_request_concepts', about?.conceptId], ['creative_request_rounds', about?.roundId]] as const) {
    if (!id) continue
    const { data } = isUuid(id) ? await s.db.from(table).select('id').eq('id', id).eq('request_id', requestId).maybeSingle() : { data: null }
    if (!data) return MOVED
  }
  const { error } = await s.db.from('creative_request_comments').insert({
    request_id: requestId, concept_id: about?.conceptId ?? null, round_id: about?.roundId ?? null, body: text, author_id: s.me.id, author_name: s.me.name,
  })
  if (error) return failed(error, 'Your comment wasn’t saved.')
  refresh(requestId)
  return { ok: true }
}

const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

/** A slot for the browser to send a picture straight to Storage (a server action's body is capped at 1MB). */
export async function imageUploadSlot(requestId: string, contentType: string): Promise<Result<{ path: string; token: string; url: string }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(requestId)) return MOVED
  const ext = IMAGE_EXT[contentType]
  if (!ext) return no('Use a PNG, JPG or WebP picture.')
  const { data: row } = await s.db.from('creative_requests').select('id').eq('id', requestId).maybeSingle()
  if (!row) return no('That request no longer exists.')
  const { data, error } = await s.db.storage.from(REQUEST_BUCKET).createSignedUploadUrl(`requests/${requestId}/${crypto.randomUUID()}.${ext}`)
  if (error || !data) return failed(error, 'Could not start the upload.')
  return { ok: true, path: data.path, token: data.token, url: publicUrl(data.path) }
}

const BRAND_KINDS = ['guidelines', 'logo', 'product_images', 'fonts']

export async function brandFileSlot(brandId: string, contentType: string, byteSize: number): Promise<Result<{ path: string; token: string }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand first.')
  if (!BRAND_DOC_TYPES[contentType]) return no('Use a PDF, Word, PowerPoint, picture, font or .zip file.')
  if (!(byteSize > 0 && byteSize <= MAX_BRAND_DOC_BYTES)) return no(`The file must be under ${MAX_BRAND_DOC_BYTES / 1048576}MB.`)
  const { data, error } = await s.db.storage.from(BRAND_DOC_BUCKET).createSignedUploadUrl(brandDocPath(brandId, contentType))
  if (error || !data) return failed(error, 'Could not start the upload.')
  return { ok: true, path: data.path, token: data.token }
}

export async function attachBrandFile(brandId: string, input: { path: string; fileName: string; contentType: string; byteSize: number; kind: string }): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  const spec = BRAND_DOC_TYPES[input?.contentType]
  if (!isUuid(brandId) || !spec || !BRAND_KINDS.includes(input.kind)) return no('That file can’t be added here.')
  if (!input.path.startsWith(`${brandId}/`) || input.path.includes('..') || !input.path.endsWith(`.${spec.ext}`)) return no('That upload does not belong to this brand.')
  if (!(input.byteSize > 0 && input.byteSize <= MAX_BRAND_DOC_BYTES)) return no('That file is outside the size limit.')
  const { data: { user } } = await s.db.auth.getUser()
  const { error } = await s.db.from('brand_documents').insert({
    brand_id: brandId, storage_path: input.path, file_name: safeDocName(input.fileName, input.contentType), mime_type: input.contentType,
    byte_size: Math.round(input.byteSize), uploaded_by: user?.id ?? null, uploaded_by_name: s.me.name, kind: input.kind,
  })
  if (error) return failed(error, 'The file wasn’t saved.')
  revalidatePath('/requests', 'layout')
  revalidatePath(`/brands/${brandId}`)
  return { ok: true }
}
