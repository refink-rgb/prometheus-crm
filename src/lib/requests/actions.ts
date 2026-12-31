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
import { canReview, canReviewAds, requestPeople, requestUser, type RequestUser } from './access'
import { readMetaPicture, readOwnAds, type OwnAds } from './own-ads'
import { isMissingTable, loadBrandReadiness, loadBrandSetup, loadRequest, publicUrl, REQUEST_BUCKET, toProduct, type RequestDetail } from './server'
import { mustHave } from './readiness'
import { canSuggest, competitorAds, readJob, suggest } from './suggest-server'
import { takeTurns } from './suggest'
import { readStore, type StoreProduct } from './store'
import {
  approvedRound, conceptMissing, conceptPlan, filePrefix, inSentence, isSize, inStore, LAYOUTS, libraryPick, MAX_PICKS, OPTION_WORDS, readAnswers, readChecks,
  readPhotos, readPoints, requestMissing, REQUESTS_MIGRATION, reviewMissing, roundOf, roundReady, toAnswer, toAnswerInBrief, adCode, safeUrl, started, SUGGESTED, toReview, words,
  type Answers, type BrandOption, type Competitor, type OptionKind, type Concept, type Layout, type Pick, type Point, type Product, type Snapshot, type Status,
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
async function open(id: string, status: Status, who: 'maker' | 'reviewer' | 'lead' | 'strategist'): Promise<{ me: RequestUser; db: Db; d: RequestDetail } | Fail> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id)) return no('That request no longer exists.')
  const { detail } = await loadRequest(s.db, id)
  if (!detail) return no('That request no longer exists.')
  if (who === 'maker' && !s.me.isMaker) return no('Only the person making the ads can change this.')
  if (who === 'maker' && status === 'making' && detail.request.lead_id === s.me.id) return no('You check these ads as the client lead, so someone else has to make them.')
  if (who === 'reviewer' && !canReview(s.me, detail.request)) return no('Only a strategist can review this request.')
  if (who === 'strategist' && !canReviewAds(s.me, detail.request)) return no(detail.request.lead_id === s.me.id ? 'You did the first check, so someone else has to do the strategist’s.' : 'Only a strategist can review this request.')
  if (who === 'lead' && detail.request.lead_id !== s.me.id) return no('Only the client lead can do the first check.')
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

export async function addBrandOption(brandId: string, kind: OptionKind, name: string, body: string): Promise<Result<{ option: BrandOption }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId) || !Object.hasOwn(OPTION_WORDS, kind)) return no('Choose a brand first.')
  const n = str(name, 120), b = str(body, 4000), min = OPTION_WORDS[kind]
  if (!n) return no('Give it a short name.')
  if (words(b) < min) return no(`Write at least ${min} words. This has ${words(b)}.`)
  const { data, error } = await s.db.from('brand_request_options').insert({ brand_id: brandId, kind, name: n, body: b, created_by: s.me.id }).select('id, kind, name, body').single()
  if (error || !data) return failed(error, 'Could not save it.')
  return { ok: true, option: data as BrandOption }
}

/** The brand's store as it is now. Products we already saved get today's price, so it never goes stale. */
export async function loadStoreProducts(brandId: string): Promise<Result<{ products: StoreProduct[] }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand first.')
  const { data } = await s.db.from('brands').select('website').eq('id', brandId).maybeSingle()
  const products = data?.website ? await readStore(data.website) : null
  if (!products) return no('We couldn’t read this brand’s store. Add products by hand, and check that prices are still right.')
  const { products: saved } = await loadBrandSetup(s.db, brandId)
  await Promise.all(saved.map(async p => {
    const price = inStore(p, products)?.price
    if (!price || price === p.price) return
    const { error } = await s.db.from('brand_products').update({ price, updated_at: now() }).eq('id', p.id)
    if (error) console.error('[requests] price update:', error.message)
  }))
  return { ok: true, products }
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

export async function saveProduct(productId: string, input: { photos: string[]; points: Point[]; price: string | null; url: string | null }): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(productId)) return no('That product no longer exists.')
  const { data, error } = await s.db.from('brand_products').update({ photos: readPhotos(input?.photos), points: readPoints(input?.points), price: str(input?.price, 40) || null, url: safeUrl(input?.url) || null, updated_at: now() }).eq('id', productId).select('id')
  if (error) return failed(error, 'Product not saved.')
  return data?.length ? { ok: true } : no('That product no longer exists.')
}

/** Everything the form needs to know about a brand, read fresh so an upload in another tab counts. */
async function formContext(db: Db, brandId: string) {
  const [[ready], setup] = await Promise.all([loadBrandReadiness(db, brandId), loadBrandSetup(db, brandId)])
  return { gaps: ready ? mustHave(ready.readiness) : [], ...setup }
}

/** Who is getting a brand item we miss: someone on the team, or 'client'. Empty clears it. */
export async function setGapOwner(brandId: string, item: string, owner: string): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('That brand no longer exists.')
  const [ready] = await loadBrandReadiness(s.db, brandId)
  const gap = ready?.readiness.missing.find(i => i.required && i.key === item)
  if (!gap) return no('We have that now. Reload the page.')
  if (owner && owner !== 'client' && !(await requestPeople()).all.some(p => p.id === owner)) return no('Choose someone from the list.')
  const { error } = owner
    ? await s.db.from('brand_request_owners').upsert({ brand_id: brandId, item, owner, updated_at: now() })
    : await s.db.from('brand_request_owners').delete().eq('brand_id', brandId).eq('item', item)
  if (error) return failed(error, 'Not saved.')
  if (owner && owner !== 'client' && owner !== s.me.id) await createNotifications([{ recipient_id: owner, actor_id: s.me.id, actor_label: s.me.name, type: 'assigned', brand_id: brandId, title: `Get the ${inSentence(gap.label)} for ${ready.name}`, body: 'No ads can start for this brand until we have it.', link: '/requests/brands' }])
  revalidatePath('/requests', 'layout')
  return { ok: true }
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
    angle: ctx.options.find(o => o.id === answers.angleId) ?? null,
    products,
  }

  // The brief starts with one concept per idea, so the maker never opens a blank page.
  const ideas = [
    ...answers.picks.map(p => ({ name: p.label, ref: p.image, keep: p.keep })),
    ...answers.ideas.filter(started).map(i => ({ name: '', ref: i.image, keep: [i.desc.trim(), i.link.trim()].filter(Boolean).join('\n') })),
  ]
  const plan = conceptPlan(answers.ads!, answers.versions)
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
    const { data: r } = await s.db.from('creative_requests').select('lead_id').eq('id', id).maybeSingle()
    if (r?.lead_id === makerId) return no('That person is the client lead. Whoever makes the ads can’t also check them.')
  }
  const { data, error } = await s.db.from('creative_requests').update({ maker_id: makerId, updated_at: now() }).eq('id', id).select('id')
  if (error || !data?.length) return failed(error, 'Could not save who makes the ads.')
  const { detail } = await loadRequest(s.db, id)
  if (detail) await tell(s.me, makerId, detail, 'You’re making the ads for a request')
  refresh(id)
  return { ok: true }
}

/** The client lead. Never the maker or the strategist, so the ads always get two checks by two people. */
export async function setLead(id: string, leadId: string | null): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id) || (leadId !== null && !isUuid(leadId))) return no('Choose someone from the list.')
  const { detail } = await loadRequest(s.db, id)
  if (!detail) return no('That request no longer exists.')
  const { request } = detail
  if (leadId) {
    if (!(await requestPeople()).all.some(p => p.id === leadId)) return no('That person can’t open Requests yet.')
    if (leadId === request.maker_id) return no('That person is making the ads, so someone else has to check them.')
    if (leadId === request.strategist_id) return no('That person does the strategist’s check. The first check needs someone else.')
  }
  const { data, error } = await s.db.from('creative_requests').update({ lead_id: leadId, updated_at: now() }).eq('id', id).eq('status', request.status).select('id')
  if (error || !data?.length) return failed(error, 'Could not save the client lead.')
  await tell(s.me, leadId, detail, request.status === 'lead_review' ? 'Ads are ready for your first check' : 'You’re the client lead on a request')
  refresh(id)
  return { ok: true }
}

// ── the brief ────────────────────────────────────────────────────────────

const CONCEPT_TEXT = { name: 200, why: 2000, reference_label: 200, take: 2000, change: 2000, notes: 2000, headline_a: 300, headline_b: 300, headline_c: 300, headline_d: 300, headline_e: 300, small_text: 500, button: 60 } as const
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
  const quiet = r.d.concepts.flatMap(c => toAnswerInBrief(c, r.d.comments, r.d.request.maker_id ?? r.me.id).filter(x => !x.reply).map(() => c.n))
  if (quiet.length) return no(needReply(quiet.length, `concept ${quiet[0]}`))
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

const needReply = (n: number, first: string) => `${n} comment${n === 1 ? ' still needs' : 's still need'} a reply saying what you did. First: ${first}.`

/** What was done about one comment, on the brief or on an ad's last try. Empty takes the reply back. */
export async function replyToComment(requestId: string, commentId: string, body: string): Promise<Result> {
  let r = await open(requestId, 'making', 'maker')
  if (r === MOVED) r = await open(requestId, 'brief', 'maker')
  if (isFail(r)) return r
  const { request, ads, concepts, comments } = r.d, maker = request.maker_id ?? r.me.id
  const mine = request.status === 'brief' ? concepts.flatMap(c => toAnswerInBrief(c, comments, maker))
    : ads.flatMap(a => (roundOf(a, request.current_round) ? toAnswer(a, request.current_round, comments, maker) : []))
  if (!mine.some(c => c.id === commentId)) return MOVED
  const reply = str(body, 2000) || null
  const { error } = await r.db.from('creative_request_comments').update({ reply, reply_by: reply && r.me.name }).eq('id', commentId).eq('request_id', requestId)
  if (error) return failed(error, 'Your reply wasn’t saved.')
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
  const quiet = current.flatMap(a => toAnswer(a, request.current_round, r.d.comments, request.maker_id ?? r.me.id).filter(c => !c.reply).map(() => adCode(a.n, a.version)))
  if (quiet.length) return no(needReply(quiet.length, `ad ${quiet[0]}`))
  if (!request.lead_id) return no('Choose the client lead at the top of the page first. They check the ads before the strategist.')
  // Whoever sends the ads made them, if nobody was picked: the checks must come from other people.
  const maker_id = request.maker_id ?? r.me.id
  if (request.lead_id === maker_id) return no('The client lead can’t be the person who made the ads. Choose someone else.')
  const bad = await moveOn(r.db, requestId, 'making', { status: 'lead_review', ads_sent_at: now(), maker_id })
  if (bad) return bad
  await tell(r.me, request.lead_id, r.d, 'Ads are ready for your first check')
  refresh(requestId)
  return { ok: true }
}

export type AdStage = 'lead' | 'strategist'
const STAGE: Record<AdStage, Status> = { lead: 'lead_review', strategist: 'ads_review' }
const isStage = (v: unknown): v is AdStage => v === 'lead' || v === 'strategist'
const reviewing = (d: RequestDetail, stage: AdStage) => toReview(d.ads, stage, d.request.current_round, d.request.lead_passed_at)

export async function reviewAd(requestId: string, stage: AdStage, roundId: string, review: 'ok' | 'fix'): Promise<Result> {
  if (!isStage(stage)) return MOVED
  const r = await open(requestId, STAGE[stage], stage)
  if (isFail(r)) return r
  if ((review !== 'ok' && review !== 'fix') || !reviewing(r.d, stage).some(x => x.r.id === roundId)) return MOVED
  const { error } = await r.db.from('creative_request_rounds')
    .update(stage === 'lead' ? { lead_review: review, lead_reviewed_by: r.me.id } : { review, reviewed_by: r.me.id, reviewed_at: now() })
    .eq('id', roundId).eq('request_id', requestId)
  if (error) return failed(error, 'Your choice wasn’t saved.')
  refresh(requestId)
  return { ok: true }
}

/** The client lead's or the strategist's review. Anything sent back goes to the maker, then through both checks again. */
/** When the strategist has approved every ad, the batch only goes to the client once they confirm it (`toClient`). */
export async function sendAdsReview(requestId: string, stage: AdStage, toClient = false): Promise<Result<{ again: number }> | { ok: false; error: ''; confirm: number }> {
  if (!isStage(stage)) return MOVED
  const r = await open(requestId, STAGE[stage], stage)
  if (isFail(r)) return r
  const { d } = r
  const { request } = d, round = request.current_round, list = reviewing(d, stage)
  const mark = (x: { lead: Concept['review']; review: Concept['review'] }) => (stage === 'lead' ? x.lead : x.review)
  const from = stage === 'lead' ? request.ads_sent_at : request.lead_passed_at
  const todo = reviewMissing(list.map(({ ad, r: x }) => ({ label: `ad ${adCode(ad.n, ad.version)}`, review: mark(x), commented: since(d, from, c => c.round_id === x.id) })))
  if (todo.length) return no(todo.length === 1 ? `${todo[0]}.` : `${todo.length} ads are still open. First: ${inSentence(todo[0])}.`)
  const again = list.filter(x => mark(x.r) === 'fix')
  if (again.length) {
    const { error } = await r.db.from('creative_request_rounds').upsert(again.map(({ ad }) => ({ request_id: requestId, ad_id: ad.id, round: round + 1 })), { onConflict: 'ad_id,round', ignoreDuplicates: true })
    if (error) return failed(error, 'Could not send your review.')
  } else if (stage === 'strategist') {
    if (!d.ads.every(approvedRound)) return MOVED
    if (toClient !== true) return { ok: false, error: '', confirm: d.ads.length }
  }
  const bad = await moveOn(r.db, requestId, STAGE[stage], again.length ? { status: 'making', current_round: round + 1 }
    : stage === 'lead' ? { status: 'ads_review', lead_passed_at: now() } : { status: 'client_review' })
  if (bad) return bad
  if (again.length) await tell(r.me, request.maker_id, d, `${again.length} ad${again.length === 1 ? ' needs' : 's need'} changes`)
  else await tell(r.me, stage === 'lead' ? request.strategist_id : request.maker_id, d, stage === 'lead' ? 'Your ads are ready to review' : 'The strategist approved the ads. The client is next')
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

// ── inspiration ──────────────────────────────────────────────────────────

export async function addCompetitor(brandId: string, name: string): Promise<Result<{ competitor: Competitor }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand first.')
  const n = str(name, 120)
  if (!n) return no('Write the competitor’s name.')
  const { data, error } = await s.db.from('brand_competitors').insert({ brand_id: brandId, name: n, created_by: s.me.id }).select('id, name').single()
  if (error?.code === '23505') return no(`${n} is already on the list.`)
  if (error || !data) return failed(error, 'Could not add the competitor.')
  return { ok: true, competitor: data }
}

export async function removeCompetitor(id: string): Promise<Result> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(id)) return no('That competitor is no longer on the list.')
  const { error } = await s.db.from('brand_competitors').delete().eq('id', id)
  return error ? failed(error, 'Could not remove it.') : { ok: true }
}

export async function loadOwnAds(brandId: string): Promise<Result<OwnAds>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  if (!isUuid(brandId)) return no('Choose a brand first.')
  try { return { ok: true, ...await readOwnAds(s.db, brandId) } } catch (e) {
    console.error('[requests] own ads:', e instanceof Error ? e.message : e)
    return no('The brand’s ads didn’t load. Try again in a moment.')
  }
}

/** The draft's brand, for finding ads. */
async function draftBrand(db: Db, requestId: string) {
  if (!isUuid(requestId)) return null
  const { data } = await db.from('creative_requests').select('brand:brands(id, name, meta_ad_account_id)').eq('id', requestId).eq('status', 'draft').maybeSingle()
  return (data?.brand ?? null) as unknown as { id: string; name: string; meta_ad_account_id: string | null } | null
}

async function copyMetaAd(db: Db, requestId: string, account: string, adId: string): Promise<Result<{ url: string }>> {
  const picture = await readMetaPicture(account, adId).catch(() => null)
  const ext = picture && IMAGE_EXT[picture.type]
  if (!picture || !ext) return no('That ad’s picture didn’t load. Try another one.')
  const slot = await db.storage.from(REQUEST_BUCKET).createSignedUploadUrl(`requests/${requestId}/${crypto.randomUUID()}.${ext}`)
  if (slot.error || !slot.data) return failed(slot.error, 'Could not save that picture.')
  const { error } = await db.storage.from(REQUEST_BUCKET).uploadToSignedUrl(slot.data.path, slot.data.token, picture.bytes, { contentType: picture.type, cacheControl: '31536000' })
  return error ? failed(error, 'Could not save that picture.') : { ok: true, url: publicUrl(slot.data.path) }
}

/** A lasting copy of an ad's picture from Meta, for the request to keep. */
export async function keepOwnAd(requestId: string, adId: string): Promise<Result<{ url: string }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  const account = /^\d{5,30}$/.test(adId) && (await draftBrand(s.db, requestId))?.meta_ad_account_id
  return account ? copyMetaAd(s.db, requestId, account, adId) : MOVED
}

const idsFrom = (v: unknown) => new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').slice(0, 5000))
const NEEDS_MORE = 'Choose a product, an audience or an angle first. Then we can suggest ads that fit.'
const said = (what: string) => (e: unknown) => { console.error(`[requests] ${what}:`, e instanceof Error ? e.message : e); return null }

/** Library ads that fit this request, each with a line on why. `seen` are ads already shown or picked. */
export async function suggestAds(requestId: string, raw: Answers, seen: string[]): Promise<Result<{ picks: Pick[] }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  const brand = await draftBrand(s.db, requestId)
  if (!brand) return MOVED
  const job = await readJob(s.db, requestId, brand, readAnswers(raw)).catch(said('suggestions'))
  if (job && !canSuggest(job.ask)) return no(NEEDS_MORE)
  const found = job && await suggest(job, idsFrom(seen), SUGGESTED).catch(said('suggestions'))
  return found ? { ok: true, picks: found.map(x => libraryPick(x.ad, 'library', x.why)) } : no('The suggestions didn’t load. Try again, or search the library below.')
}

/** Fills the empty places: one from the brand's own ads, one from competitors, one from the library, and round again. */
export async function pickForMe(requestId: string, raw: Answers, count: number, skipped: string[]): Promise<Result<{ picks: Pick[]; note: string }>> {
  const s = await begin()
  if (!s) return NOT_ALLOWED
  const brand = await draftBrand(s.db, requestId)
  if (!brand) return MOVED
  const answers = readAnswers(raw)
  const n = Math.min(Math.max(Math.trunc(Number(count)) || 0, 0), MAX_PICKS - answers.picks.length)
  const skip = new Set([...idsFrom(skipped), ...answers.picks.map(p => p.id)])
  const job = await readJob(s.db, requestId, brand, answers).catch(said('pick for me'))
  if (!job) return no('We couldn’t pick ads right now. Try again in a moment.')
  const [own, theirs, found] = await Promise.all([
    readOwnAds(s.db, brand.id).catch(said('own ads')),
    competitorAds(job, skip).catch(said('competitor ads')),
    canSuggest(job.ask) ? suggest(job, skip, Math.min(n, 40)).catch(said('suggestions')) : null,
  ])
  const lists: Pick[][] = [
    (own?.ads ?? []).filter(x => !skip.has(x.id) && !job.used.has(x.id)).map(x => ({ id: x.id, image: x.image, label: x.label, keep: '', why: own?.by === 'spend' ? x.detail : 'Approved by the client', from: 'own' })),
    takeTurns(theirs ?? [], n).map(ad => libraryPick(ad, 'competitor', 'From one of the competitors')),
    (found ?? []).map(x => libraryPick(x.ad, 'library', x.why)),
  ]
  // Meta's picture links expire, so those ads are copied first. One that can't be copied gives its place to the next.
  const copied = new Map<string, string>(), broken = new Set<string>()
  let picks: Pick[] = []
  for (let i = 0; i < 4; i++) {
    picks = takeTurns(lists.map(l => l.filter(p => !broken.has(p.id))), n)
    const todo = picks.filter(p => p.id.startsWith('meta-') && !copied.has(p.id))
    if (!todo.length) break
    await Promise.all(todo.map(async p => {
      const r = await copyMetaAd(s.db, requestId, brand.meta_ad_account_id ?? '', p.id.slice(5))
      if (r.ok) copied.set(p.id, r.url); else broken.add(p.id)
    }))
  }
  picks = picks.flatMap(p => (p.id.startsWith('meta-') ? (copied.has(p.id) ? [{ ...p, image: copied.get(p.id)! }] : []) : [p]))
  const note = !canSuggest(job.ask) ? NEEDS_MORE : !found ? 'The library suggestions didn’t load, so none of these are from the library. Try again in a moment for more.' : ''
  if (!picks.length) return no(note || 'We found no ads to pick. Search the library, or describe your own idea.')
  return { ok: true, picks, note: picks.length < n || !found ? note : '' }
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
