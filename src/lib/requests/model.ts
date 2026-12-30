// Creative requests: types, wording and the rules that decide what is missing.
// Pure, no imports, safe for server and browser. Tested in model.test.ts.

export const REQUESTS_MIGRATION = '20261230_creative_requests.sql'

export type Status = 'draft' | 'brief' | 'brief_review' | 'making' | 'ads_review' | 'done'
export type Review = 'ok' | 'fix' | null
export type Size = '4:5' | '9:16' | '1:1' | '16:9'
export type Version = 'A' | 'B'
export type Layout = 'top' | 'bottom' | 'left' | 'right' | 'photo'

/** What is happening, and who has to act next. */
export const STATUSES: Record<Status, { label: string; turn: 'strategist' | 'maker' | null; next: string }> = {
  draft:        { label: 'Draft',            turn: 'strategist', next: 'Finish the request and send it' },
  brief:        { label: 'Writing the brief', turn: 'maker',     next: 'Write the concepts and send the brief' },
  brief_review: { label: 'Brief to review',  turn: 'strategist', next: 'Review the brief' },
  making:       { label: 'Making the ads',   turn: 'maker',      next: 'Upload the ads and check them' },
  ads_review:   { label: 'Ads to review',    turn: 'strategist', next: 'Review the ads' },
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
export const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

/** "Brand DNA" inside a sentence is "brand DNA". */
export const inSentence = (label: string) => label.charAt(0).toLowerCase() + label.slice(1)

// ── the form ─────────────────────────────────────────────────────────────

export interface Pick { id: string; image: string; label: string; keep: string }
export interface Idea { desc: string; link: string; image: string }
export interface Answers {
  /** What the strategist decided about each missing brand item. */
  missing: Record<string, 'get' | 'go'>
  audienceId: string
  toneId: string
  angle: string
  productIds: string[]
  ads: number | null
  sizes: Size[]
  due: string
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
  missing: {}, audienceId: '', toneId: '', angle: '', productIds: [], ads: null, sizes: ['4:5', '9:16'], due: '',
  landing: '', offerMode: '', offer: '', showPrice: '', theme: '', picks: [], ideas: [], note: '', confirmed: false,
}

export interface Point { feature: string; benefit: string }
export interface Product { id: string; name: string; url: string | null; price: string | null; photos: string[]; points: Point[] }
export interface BrandOption { id: string; kind: 'audience' | 'tone'; name: string; body: string }
export interface Snapshot { audience: BrandOption | null; tone: BrandOption | null; products: Product[]; waiting: string[] }

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const text = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '')
export const safeUrl = (v: unknown): string => (typeof v === 'string' && /^https?:\/\//i.test(v.trim()) ? v.trim().slice(0, 2000) : '')
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** JSONB and browser input both come through here: nothing is trusted to have the right shape. */
export function readAnswers(raw: unknown): Answers {
  const a = rec(raw)
  const ads = Number(a.ads)
  const missing: Answers['missing'] = {}
  for (const [k, v] of Object.entries(rec(a.missing))) if (v === 'get' || v === 'go') missing[k.slice(0, 40)] = v
  return {
    missing,
    audienceId: text(a.audienceId, 40), toneId: text(a.toneId, 40), angle: text(a.angle),
    productIds: [...new Set(arr(a.productIds).filter((x): x is string => typeof x === 'string'))].slice(0, 20),
    ads: a.ads !== null && a.ads !== '' && Number.isInteger(ads) && ads >= 1 && ads <= MAX_ADS ? ads : null,
    sizes: Array.isArray(a.sizes) ? SIZES.map(s => s.id).filter(s => (a.sizes as unknown[]).includes(s)) : [...EMPTY_ANSWERS.sizes],
    due: /^\d{4}-\d{2}-\d{2}$/.test(text(a.due)) ? text(a.due) : '',
    landing: text(a.landing, 2000),
    offerMode: a.offerMode === 'none' || a.offerMode === 'offer' ? a.offerMode : '',
    offer: text(a.offer),
    showPrice: a.showPrice === 'yes' || a.showPrice === 'no' ? a.showPrice : '',
    theme: text(a.theme, 400),
    picks: arr(a.picks).map(rec).filter(p => p.id && safeUrl(p.image)).slice(0, 60)
      .map(p => ({ id: text(p.id, 200), image: safeUrl(p.image), label: text(p.label, 200), keep: text(p.keep, 1000) })),
    ideas: arr(a.ideas).map(rec).slice(0, 30).map(i => ({ desc: text(i.desc, 2000), link: text(i.link, 2000), image: safeUrl(i.image) })),
    note: text(a.note),
    confirmed: a.confirmed === true,
  }
}

export const readPoints = (raw: unknown): Point[] =>
  arr(raw).map(rec).map(p => ({ feature: text(p.feature, 500), benefit: text(p.benefit, 500) })).filter(p => p.feature || p.benefit).slice(0, 12)
export const readPhotos = (raw: unknown): string[] => [...new Set(arr(raw).map(safeUrl).filter(Boolean))].slice(0, 12)

export const STEPS = ['Brand', 'Audience and tone', 'Products', 'What you need', 'Offer', 'Inspiration', 'Check and send'] as const

/** A missing brand item the strategist has to decide about. */
export interface Gap { key: string; label: string; file: string }

export interface FormContext { gaps: Gap[]; options: BrandOption[]; products: Product[] }

/** Everything still to do before the request can be sent, and on which step. */
export function requestMissing(a: Answers, ctx: FormContext): { step: number; text: string }[] {
  const out: { step: number; text: string }[] = []
  const need = (step: number, ok: unknown, t: string) => { if (!ok) out.push({ step, text: t }) }
  for (const g of ctx.gaps) need(0, a.missing[g.key], `Decide what to do about the missing ${inSentence(g.label)}`)
  need(1, ctx.options.some(o => o.kind === 'audience' && o.id === a.audienceId), 'Choose who the ads talk to')
  need(1, ctx.options.some(o => o.kind === 'tone' && o.id === a.toneId), 'Choose a tone')
  const chosen = a.productIds.map(id => ctx.products.find(p => p.id === id)).filter((p): p is Product => !!p)
  need(2, chosen.length, 'Choose at least one product')
  for (const p of chosen) {
    need(2, p.photos.length, `Add a photo of ${p.name}`)
    need(2, p.points.some(x => x.feature.trim() && x.benefit.trim()), `Write one selling point for ${p.name}, with its benefit`)
  }
  need(3, a.ads, `Say how many ads you need, from 1 to ${MAX_ADS}`)
  need(3, a.sizes.length, 'Choose at least one size')
  need(3, a.due, 'Choose the date you need them')
  need(3, safeUrl(a.landing), 'Add the page the ads lead to, starting with https://')
  need(4, a.offerMode, 'Say if there is an offer')
  need(4, a.offerMode !== 'offer' || a.offer.trim(), 'Write what the offer is')
  need(4, a.showPrice, 'Say if the ads can show the price')
  need(5, a.picks.length + a.ideas.filter(i => i.desc.trim()).length, 'Choose at least one idea or add your own')
  a.ideas.forEach((i, n) => need(5, i.desc.trim(), `Describe your own idea ${n + 1}, or remove it`))
  need(6, a.confirmed, 'Confirm that the products, offer and dates are right')
  return out
}

// ── ads and concepts ─────────────────────────────────────────────────────

/** 20 ads = 10 concepts in an A and a B version. An odd number leaves the last concept with only A. */
export function conceptPlan(ads: number): { n: number; versions: Version[] }[] {
  return Array.from({ length: Math.ceil(ads / 2) }, (_, i) => ({ n: i + 1, versions: i * 2 + 1 < ads ? ['A', 'B'] : ['A'] }))
}
export function describeAds(ads: number | null, sizes: number): string {
  if (!ads) return ''
  const plan = conceptPlan(ads)
  const pairs = plan.filter(c => c.versions.length === 2).length
  const single = plan.length - pairs
  const s = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const what = pairs && single ? `${s(pairs, 'concept')} in two versions and 1 with a single version`
    : pairs ? `${s(pairs, 'concept')}, each in two versions` : '1 concept in one version'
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
  const m = base.match(/(?:^|[^a-z0-9])0*(\d{1,2})\s*([ab])$/i)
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
  take: string; change: string; notes: string; headline_a: string; headline_b: string; small_text: string; button: string
  photo_url: string | null; layout: Layout; review: Review
}
export interface Comment { id: string; concept_id: string | null; round_id: string | null; body: string; author_name: string; created_at: string }
export interface Question { id: string; question: string; answer: string | null; answered_by: string | null }
export interface AdFile { size: Size; path: string; url: string }
export interface Round { id: string; round: number; checks: Check[]; review: Review; files: AdFile[] }
export interface Ad { id: string; concept_id: string; n: number; version: Version; rounds: Round[] }

export function conceptMissing(c: Concept): string[] {
  return [
    !c.name.trim() && 'a name', !c.why.trim() && 'why it should work', !c.reference_url && 'a reference ad',
    !c.headline_a.trim() && 'the headline for version A',
    c.versions.includes('B') && !c.headline_b.trim() && 'the headline for version B',
    !c.photo_url && 'a product photo',
  ].filter((x): x is string => !!x)
}

export const roundOf = (ad: Ad, round: number) => ad.rounds.find(r => r.round === round) ?? null
/** The newest approved try, which is what gets downloaded. */
export const approvedRound = (ad: Ad): Round | null =>
  [...ad.rounds].sort((a, b) => b.round - a.round).find(r => r.review === 'ok') ?? null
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
