// Creative requests: types, wording and the rules that decide what is missing.
// Pure, no imports, safe for server and browser. Tested in model.test.ts.

export const REQUESTS_MIGRATION = '20261230_creative_requests.sql'

export type Status = 'draft' | 'brief' | 'brief_review' | 'making' | 'lead_review' | 'ads_review' | 'client_review' | 'done'
export type Review = 'ok' | 'fix' | null
export type Size = '4:5' | '9:16' | '1:1' | '16:9'
/** The versions one concept can have, in order. */
export const VERSIONS = ['A', 'B', 'C', 'D', 'E'] as const
export type Version = (typeof VERSIONS)[number]
export type Layout = 'top' | 'bottom' | 'left' | 'right' | 'photo'

/** What is happening, and who has to act next. */
export const STATUSES: Record<Status, { label: string; turn: 'strategist' | 'maker' | 'lead' | 'client' | null; next: string }> = {
  draft:        { label: 'Draft',            turn: 'strategist', next: 'Finish the request and send it' },
  brief:        { label: 'Writing the brief', turn: 'maker',     next: 'Write the concepts and send the brief' },
  brief_review: { label: 'Brief to review',  turn: 'strategist', next: 'Review the brief' },
  making:       { label: 'Making the ads',   turn: 'maker',      next: 'Upload the ads and check them' },
  lead_review:  { label: 'First check',      turn: 'lead',       next: 'Check the ads before the strategist sees them' },
  ads_review:   { label: 'Ads to review',    turn: 'strategist', next: 'Review the ads' },
  client_review: { label: 'With the client', turn: 'client',     next: 'Approve the ads' },
  done:         { label: 'Done',             turn: null,         next: 'Download the final ads' },
}

// The 9:16 ending is Roberto's rule: always "_vertical". 4:5 has no ending.
export const SIZES: { id: Size; label: string; ending: string; ratio: number }[] = [
  { id: '4:5',  label: '4:5 feed',      ending: '',          ratio: 4 / 5 },
  { id: '9:16', label: '9:16 vertical', ending: '_vertical', ratio: 9 / 16 },
  { id: '1:1',  label: '1:1 square',    ending: '_square',   ratio: 1 },
  { id: '16:9', label: '16:9 wide',     ending: '_wide',     ratio: 16 / 9 },
]
export const isSize = (v: unknown): v is Size => SIZES.some(s => s.id === v)
export const LAYOUTS: { id: Layout; label: string }[] = [
  { id: 'top', label: 'Words on top' },
  { id: 'bottom', label: 'Words at the bottom' },
  { id: 'left', label: 'Words on the left' },
  { id: 'right', label: 'Words on the right' },
  { id: 'photo', label: 'Words over a full photo' },
]

export const MAX_ADS = 100
export const MIN_AUDIENCE_WORDS = 40
export const MIN_TONE_WORDS = 15
export const MIN_ANGLE_WORDS = 15
export const OPTION_WORDS: Record<OptionKind, number> = { audience: MIN_AUDIENCE_WORDS, tone: MIN_TONE_WORDS, angle: MIN_ANGLE_WORDS }
export const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

/** "Brand DNA" inside a sentence is "brand DNA". */
export const inSentence = (label: string) => label.charAt(0).toLowerCase() + label.slice(1)

// ── the form ─────────────────────────────────────────────────────────────

/** Where a picked ad came from: the brand itself, a competitor, or the shared library. */
export const SOURCES = ['own', 'competitor', 'library'] as const
export type Source = (typeof SOURCES)[number]
/** `keep` is what the strategist likes about it, `why` is our reason for suggesting it. */
export interface Pick { id: string; image: string; label: string; keep: string; why?: string; from: Source }
/** How many library ads we suggest at a time. */
export const SUGGESTED = 20
export const MAX_PICKS = 60
/** An ad the brand used as a starting point this recently isn't suggested again. */
export const RECENT_DAYS = 90
const pretty = (v: string) => { const t = v.replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1) }
export const libraryPick = (ad: { id: string; public_url?: string; brand?: string; ad_archetype?: string }, from: Source, why = ''): Pick =>
  ({ id: ad.id, image: ad.public_url ?? '', label: [pretty(ad.brand || 'Unknown brand'), ad.ad_archetype && pretty(ad.ad_archetype)].filter(Boolean).join(', '), keep: '', why, from })
export interface Competitor { id: string; name: string }
export interface Idea { desc: string; link: string; image: string }
export const PAGE_TYPES = [
  { id: 'product', label: 'Product page' }, { id: 'collection', label: 'Collection page' }, { id: 'home', label: 'Home page' },
  { id: 'offer', label: 'Offer page' }, { id: 'landing', label: 'Landing page' }, { id: 'quiz', label: 'Quiz' },
  { id: 'article', label: 'Article or blog post' }, { id: 'custom', label: 'Custom page' },
] as const
export type PageType = (typeof PAGE_TYPES)[number]['id']
export const pageLabel = (t: PageType | '') => PAGE_TYPES.find(x => x.id === t)?.label ?? ''

export interface Answers {
  audienceId: string
  toneId: string
  angleId: string
  productIds: string[]
  /** The total. The number of concepts follows from it and the versions. */
  ads: number | null
  /** Versions per concept. */
  versions: number
  sizes: Size[]
  due: string
  pageType: PageType | ''
  /** The page the ads lead to. Product pages come from the products instead. */
  landing: string
  offerMode: '' | 'none' | 'offer'
  offer: string
  showPrice: '' | 'yes' | 'no'
  theme: string
  picks: Pick[]
  ideas: Idea[]
  note: string
  confirmed: boolean
}
export const EMPTY_ANSWERS: Answers = {
  audienceId: '', toneId: '', angleId: '', productIds: [], ads: null, versions: 2, sizes: ['4:5', '9:16'], due: '',
  pageType: '', landing: '', offerMode: '', offer: '', showPrice: '', theme: '', picks: [], ideas: [], note: '', confirmed: false,
}

export interface Point { feature: string; benefit: string }
export interface Product { id: string; name: string; url: string | null; price: string | null; photos: string[]; points: Point[] }
export type OptionKind = 'audience' | 'tone' | 'angle'
export interface BrandOption { id: string; kind: OptionKind; name: string; body: string }
export interface Snapshot { audience: BrandOption | null; tone: BrandOption | null; angle: BrandOption | null; products: Product[] }

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const text = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '')
export const safeUrl = (v: unknown): string => (typeof v === 'string' && /^https?:\/\//i.test(v.trim()) ? v.trim().slice(0, 2000) : '')
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** JSONB and browser input both come through here: nothing is trusted to have the right shape. */
export function readAnswers(raw: unknown): Answers {
  const a = rec(raw)
  const ads = Number(a.ads), versions = Number(a.versions)
  return {
    audienceId: text(a.audienceId, 40), toneId: text(a.toneId, 40), angleId: text(a.angleId, 40),
    productIds: [...new Set(arr(a.productIds).filter((x): x is string => typeof x === 'string'))].slice(0, 20),
    ads: a.ads !== null && a.ads !== '' && Number.isInteger(ads) && ads >= 1 && ads <= MAX_ADS ? ads : null,
    versions: Number.isInteger(versions) && versions >= 1 && versions <= VERSIONS.length ? versions : EMPTY_ANSWERS.versions,
    sizes: Array.isArray(a.sizes) ? SIZES.map(s => s.id).filter(s => (a.sizes as unknown[]).includes(s)) : [...EMPTY_ANSWERS.sizes],
    due: /^\d{4}-\d{2}-\d{2}$/.test(text(a.due)) ? text(a.due) : '',
    pageType: PAGE_TYPES.find(t => t.id === a.pageType)?.id ?? '',
    landing: text(a.landing, 2000),
    offerMode: a.offerMode === 'none' || a.offerMode === 'offer' ? a.offerMode : '',
    offer: text(a.offer),
    showPrice: a.showPrice === 'yes' || a.showPrice === 'no' ? a.showPrice : '',
    theme: text(a.theme, 400),
    picks: arr(a.picks).map(rec).filter(p => p.id && safeUrl(p.image)).slice(0, MAX_PICKS)
      .map(p => ({ id: text(p.id, 200), image: safeUrl(p.image), label: text(p.label, 200), keep: text(p.keep, 1000), why: text(p.why, 300), from: SOURCES.find(f => f === p.from) ?? 'library' })),
    ideas: arr(a.ideas).map(rec).slice(0, 30).map(i => ({ desc: text(i.desc, 2000), link: text(i.link, 2000), image: safeUrl(i.image) })),
    note: text(a.note),
    confirmed: a.confirmed === true,
  }
}

export const readPin = (raw: unknown): Pin | null => {
  const { size, x, y } = rec(raw)
  const ok = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1
  return isSize(size) && ok(x) && ok(y) ? { size, x, y } : null
}
/** "32.00" is "$32.00". A price someone wrote out themselves stays as they wrote it. */
export const money = (price: string) => (/^[\d.,]+( to [\d.,]+)?$/.test(price.trim()) ? price.trim().replace(/[\d.,]+/g, '$$$&') : price.trim())
/** Every link the ads lead to. Each product's ads lead to its own page. */
export const leadsTo = (a: Answers, products: Product[]): string[] =>
  [...new Set((a.pageType === 'product' ? products.map(p => p.url) : [a.landing]).map(safeUrl).filter(Boolean))]
/** An idea someone opened and left empty doesn't count, and never blocks sending. */
export const started = (i: Idea) => !!(i.desc.trim() || i.link.trim() || i.image)
export function describeIdeas(a: Answers): string {
  const n = (f: Source) => a.picks.filter(p => p.from === f).length
  return ([[n('own'), 'from the brand’s own ads'], [n('competitor'), 'from competitors'], [n('library'), 'from the library'], [a.ideas.filter(started).length, 'of your own']] as const)
    .filter(([x]) => x).map(([x, w]) => `${x} ${w}`).join(', ')
}
export const readPoints = (raw: unknown): Point[] =>
  arr(raw).map(rec).map(p => ({ feature: text(p.feature, 500), benefit: text(p.benefit, 500) })).filter(p => p.feature || p.benefit).slice(0, 12)
/** The same product in the brand's store. */
export const inStore = <T extends { url: string; name: string }>(p: { name: string; url: string | null }, store: T[]): T | undefined =>
  store.find(x => x.url === p.url) ?? store.find(x => x.name.trim().toLowerCase() === p.name.trim().toLowerCase())
export const readPhotos = (raw: unknown): string[] => [...new Set(arr(raw).map(safeUrl).filter(Boolean))].slice(0, 12)

export const STEPS = ['Brand', 'Audience and angle', 'Products', 'What you need', 'Offer', 'Inspiration', 'Check and send'] as const

/** A brand item we don't have. */
export interface Gap { key: string; label: string; file: string }

export interface FormContext { gaps: Gap[]; options: BrandOption[]; products: Product[] }

/** Everything still to do before the request can be sent, and on which step. */
export function requestMissing(a: Answers, ctx: FormContext): { step: number; text: string }[] {
  const out: { step: number; text: string }[] = []
  const need = (step: number, ok: unknown, t: string) => { if (!ok) out.push({ step, text: t }) }
  for (const g of ctx.gaps) need(0, false, `Add the ${inSentence(g.label)}. We can’t start without it`)
  need(1, ctx.options.some(o => o.kind === 'audience' && o.id === a.audienceId), 'Choose who the ads talk to')
  need(1, ctx.options.some(o => o.kind === 'tone' && o.id === a.toneId), 'Choose a tone')
  need(1, ctx.options.some(o => o.kind === 'angle' && o.id === a.angleId), 'Choose the angle')
  const chosen = a.productIds.map(id => ctx.products.find(p => p.id === id)).filter((p): p is Product => !!p)
  need(2, chosen.length, 'Choose at least one product')
  for (const p of chosen) {
    need(2, p.photos.length, `Add a photo of ${p.name}`)
    need(2, p.points.some(x => x.feature.trim() && x.benefit.trim()), `Write one selling point for ${p.name}, with its benefit`)
    need(2, a.showPrice !== 'yes' || p.price?.trim(), `Add the current price of ${p.name}, since the ads can show it`)
  }
  need(3, a.ads, `Say how many ads you need, from 1 to ${MAX_ADS}`)
  need(3, a.sizes.length, 'Choose at least one size')
  need(3, a.due, 'Choose the date you need them')
  need(3, a.pageType, 'Choose where the ads lead')
  if (a.pageType === 'product') for (const p of chosen) need(3, safeUrl(p.url), `Add the link to the page of ${p.name}, starting with https://`)
  else if (a.pageType) need(3, safeUrl(a.landing), `Add the link to the ${pageLabel(a.pageType).toLowerCase()}, starting with https://`)
  need(4, a.offerMode, 'Say if there is an offer')
  need(4, a.offerMode !== 'offer' || a.offer.trim(), 'Write what the offer is')
  need(4, a.showPrice, 'Say if the ads can show the price')
  need(5, a.picks.length + a.ideas.filter(i => i.desc.trim()).length, 'Choose at least one idea or add your own')
  a.ideas.forEach((i, n) => need(5, i.desc.trim() || !started(i), `Describe your own idea ${n + 1}, or remove it`))
  need(6, a.confirmed, 'Confirm that the products, offer and dates are right')
  return out
}

// ── ads and concepts ─────────────────────────────────────────────────────

/** 12 ads in 3 versions = 4 concepts, each as A, B and C. If it doesn't divide evenly, the last concept gets fewer. */
export function conceptPlan(ads: number, versions: number): { n: number; versions: Version[] }[] {
  return Array.from({ length: Math.ceil(ads / versions) }, (_, i) => ({ n: i + 1, versions: VERSIONS.slice(0, Math.min(versions, ads - i * versions)) }))
}
/** The total for this many concepts, kept within what one request can hold. */
export const totalAds = (concepts: number, versions: number) => Math.min(concepts, Math.floor(MAX_ADS / versions)) * versions
export function describeAds(ads: number | null, versions: number, sizes: number): string {
  if (!ads) return ''
  const plan = conceptPlan(ads, versions)
  const full = plan.filter(c => c.versions.length === plan[0].versions.length).length
  const s = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const each = s(plan[0].versions.length, 'version')
  const what = full < plan.length ? `${s(full, 'concept')} in ${each} and 1 in ${s(plan[full].versions.length, 'version')}`
    : `${s(full, 'concept')}${full > 1 ? ', each' : ''} in ${each}`
  return `${s(ads, 'ad')}: ${what}. ${s(ads * sizes, 'file')} in ${s(sizes, 'size')}.`
}

const namePart = (s: string) => s.replace(/[™℠]/g, '').normalize('NFKD').replace(/[^\w\s]/g, '').replace(/_/g, ' ').trim()
  .split(/\s+/).filter(w => w && !/^(the|in)$/i.test(w)).slice(0, 3).map(w => w[0].toUpperCase() + w.slice(1)).join('')
export const filePrefix = (brand: string, product: string) => [namePart(brand), namePart(product)].filter(Boolean).join('_') || 'Ads'
export const adCode = (n: number, v: Version) => `${String(n).padStart(2, '0')}${v}`
export const adFileName = (prefix: string, n: number, v: Version, size: Size) =>
  `${prefix}_${adCode(n, v)}${SIZES.find(s => s.id === size)?.ending ?? ''}`

/** The size a picture is, by its shape. Within 2%, so 1080x1351 still counts as 4:5. */
export function sizeOf(width: number, height: number): Size | null {
  const r = width / height
  return SIZES.find(s => Math.abs(r / s.ratio - 1) < 0.02)?.id ?? null
}
/** "Harbor_Mug_04B_vertical.jpg" is concept 4, version B. The size comes from the picture, not the name. */
export function adFromFileName(name: string): { n: number; version: Version } | null {
  const base = name.replace(/\.[a-z0-9]+$/i, '').replace(/[_\-\s](vertical|square|wide|4x5|9x16|1x1|16x9)$/i, '')
  const m = base.match(/(?:^|[^a-z0-9])0*(\d{1,2})\s*([a-e])$/i)
  return m && Number(m[1]) > 0 ? { n: Number(m[1]), version: m[2].toUpperCase() as Version } : null
}

export interface Check { q: string; pass: boolean | null; note: string }
/** Asked in plain words, with no check numbers. */
export const CHECK_QUESTIONS = [
  'Is it what the brief asked for?',
  'Does the product look real and exactly like the photo?',
  'Is the product the right size next to everything else?',
  'Are the words right, with no spelling mistakes?',
  'Are the offer and the price right?',
  'Are the logo, colors and fonts right?',
  'Can you read it easily on a phone?',
  'Does it follow the client’s rules?',
]
export function readChecks(raw: unknown): Check[] {
  const saved = arr(raw).map(rec)
  return CHECK_QUESTIONS.map(q => {
    const c = saved.find(x => x.q === q)
    return { q, pass: typeof c?.pass === 'boolean' ? c.pass : null, note: text(c?.note, 1000) }
  })
}
export const checksDone = (c: Check[]) => c.every(x => x.pass === true || (x.pass === false && x.note.trim()))

// ── rows ─────────────────────────────────────────────────────────────────

export interface Concept {
  id: string; n: number; versions: Version[]; name: string; why: string; reference_url: string | null; reference_label: string
  take: string; change: string; notes: string; headline_a: string; headline_b: string; headline_c: string; headline_d: string; headline_e: string; small_text: string; button: string
  photo_url: string | null; layout: Layout; review: Review
}
export interface Comment { id: string; concept_id: string | null; round_id: string | null; body: string; author_id: string | null; author_name: string; created_at: string; from_client: boolean; pin: Pin | null; reply: string | null; reply_by: string | null }
/** A spot on one size of an ad, from 0 to 1 across and down. */
export interface Pin { size: Size; x: number; y: number }
/** The most comments a client can leave on one ad in one round. */
export const MAX_CLIENT_NOTES = 20
/** Numbers the comments that have a pin, in order, so the number on the picture matches the one beside the words. */
export function numberPins<T extends { pin: Pin | null }>(items: T[]): (T & { n: number | null })[] {
  let n = 0
  return items.map(x => ({ ...x, n: x.pin ? ++n : null }))
}
export interface Question { id: string; question: string; answer: string | null; answered_by: string | null }
export interface AdFile { size: Size; path: string; url: string }
/** A client can send an ad back to be changed, or reject it so it starts over. Both need words. */
export type ClientReview = 'fix' | 'reject'
export interface Round { id: string; round: number; checks: Check[]; lead: Review; review: Review; reviewed_at: string | null; client: ClientReview | null; files: AdFile[] }
export interface Ad { id: string; concept_id: string; n: number; version: Version; rounds: Round[] }

export const headlineKey = (v: Version) => `headline_${v.toLowerCase() as Lowercase<Version>}` as const
export const headline = (c: Concept, v: Version) => c[headlineKey(v)]

export function conceptMissing(c: Concept): string[] {
  return [
    !c.name.trim() && 'a name', !c.why.trim() && 'why it should work', !c.reference_url && 'a reference ad',
    ...c.versions.map(v => !headline(c, v).trim() && `the headline for version ${v}`),
    !c.photo_url && 'a product photo',
  ].filter((x): x is string => !!x)
}

export const roundOf = (ad: Ad, round: number) => ad.rounds.find(r => r.round === round) ?? null
/** The try before this one. An ad skips the rounds it wasn't part of, so it isn't always round - 1. */
export const roundBefore = (ad: Ad, round: number) => ad.rounds.filter(r => r.round < round).sort((a, b) => b.round - a.round)[0] ?? null
/** The newest try the strategist approved and the client didn't send back. This is what the client sees and what gets downloaded. */
export const approvedRound = (ad: Ad): Round | null =>
  [...ad.rounds].sort((a, b) => b.round - a.round).find(r => r.review === 'ok' && !r.client) ?? null

/** A rejection needs a real reason, so "don't like it" isn't enough. */
export const REJECT_WORDS = 5
/** The comments whoever fixes the work has to answer: everyone's but their own. */
const byOthers = (c: Comment, makerId: string | null) => c.from_client || !c.author_id || c.author_id !== makerId
/** On an ad, that is every comment on the last try. */
export function toAnswer(ad: Ad, round: number, comments: Comment[], makerId: string | null): Comment[] {
  const before = roundBefore(ad, round)
  return before ? comments.filter(c => c.round_id === before.id && byOthers(c, makerId)) : []
}
/** In the brief, every comment on a concept that isn't approved yet. */
export const toAnswerInBrief = (c: Concept, comments: Comment[], makerId: string | null): Comment[] =>
  c.review === 'ok' ? [] : comments.filter(x => x.concept_id === c.id && byOthers(x, makerId))

export interface AdRound { ad: Ad; r: Round }
/** The ads to look at now. The client lead gets this round's ads. The strategist gets every ad they
 *  haven't approved yet: ones the lead passed earlier waited while the others were being fixed. */
export function toReview(ads: Ad[], stage: 'lead' | 'strategist', round: number, leadPassedAt: string | null): AdRound[] {
  return ads.flatMap(ad => {
    const r = stage === 'lead' ? roundOf(ad, round) : roundBefore(ad, Infinity)
    if (!r) return []
    const settled = stage === 'strategist' && r.review === 'ok' && r.reviewed_at && leadPassedAt && new Date(r.reviewed_at) < new Date(leadPassedAt)
    return settled ? [] : [{ ad, r }]
  })
}
export const roundLabel = (round: number) => (round === 1 ? 'QA report' : `Version ${round}`)
export const roundReady = (r: Round, sizes: Size[]) => sizes.every(s => r.files.some(f => f.size === s)) && checksDone(r.checks)

/** What stops a review from being sent. "Needs changes" always says what to change. */
export function reviewMissing(items: { label: string; review: Review; commented: boolean }[]): string[] {
  return items.flatMap(i => (!i.review ? [`Mark ${i.label}`] : i.review === 'fix' && !i.commented ? [`Say what to change in ${i.label}`] : []))
}

/** The photos to hold an ad against in the QA report. The one the concept was built from comes first,
 *  then the rest of that product. A photo uploaded in the brief belongs to no product, so with several
 *  products it stands alone: another product's photos beside the ad would mislead. */
export function productPhotos(photo: string | null | undefined, products: Product[]): { name: string; urls: string[] } {
  const p = products.find(x => photo && x.photos.includes(photo)) ?? (products.length === 1 ? products[0] : undefined)
  return { name: p?.name ?? '', urls: [...new Set([photo, ...(p?.photos ?? [])].filter((u): u is string => !!u))].slice(0, 8) }
}
