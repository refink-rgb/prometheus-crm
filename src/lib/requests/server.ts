// Reading requests and brand readiness from the database. Server only.

import type { SupabaseClient } from '@supabase/supabase-js'
import { brandReadiness, type Readiness, type ReadinessInput } from './readiness'
import {
  readAnswers, readChecks, readPin, readPhotos, readPoints, SIZES, isSize,
  type Ad, type AdFile, type Answers, type BrandOption, type ClientReview, type Comment, type Competitor, type Concept, type Product, type Question, type Review, type Size, type Snapshot, type Status,
} from './model'

type Db = SupabaseClient
type Row = Record<string, unknown>

export const REQUEST_BUCKET = 'project-images'
export const publicUrl = (path: string) =>
  `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${REQUEST_BUCKET}/${path}`

/** The tables aren't there until the migration has been run. PGRST200 is how a
 *  missing table reads when it is asked for together with its brand. */
export const isMissingTable = (e: { code?: string } | null) => !!e && ['42P01', 'PGRST200', 'PGRST205', '42703', 'PGRST204'].includes(e.code ?? '')

/** PostgREST answers at most 1,000 rows, silently. Everything that can grow past that pages. */
async function all(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999)
    if (error) throw Object.assign(new Error(error.message), { code: error.code })
    const rows = (data ?? []) as Row[]
    out.push(...rows)
    if (rows.length < 1000) return out
  }
}

export interface BrandReady { id: string; name: string; readiness: Readiness }

export async function loadBrandReadiness(db: Db, brandId?: string): Promise<BrandReady[]> {
  const mine: Record<string, string> = brandId ? { brand_id: brandId } : {}
  // This table arrives with Requests itself, and the checklist works without it.
  const owners = await all((a, b) => db.from('brand_request_owners').select('brand_id, item, owner').match(mine).order('brand_id').order('item').range(a, b)).catch(e => { if (isMissingTable(e)) return []; throw e })
  const [brands, docs, links, dna, rules] = await Promise.all([
    all((a, b) => db.from('brands').select('id, name, brand_guidelines').match(brandId ? { id: brandId } : { is_active: true }).order('name').order('id').range(a, b)),
    all((a, b) => db.from('brand_documents').select('brand_id, kind').match(mine).order('id').range(a, b)),
    all((a, b) => db.from('brand_asset_links').select('brand_id, covers').match(mine).order('id').range(a, b)),
    all((a, b) => db.from('brand_dna').select('brand_id, positioning, core_value_prop, research_markdown, logo_url, primary_font').eq('is_active', true).match(mine).order('id').range(a, b)),
    all((a, b) => db.from('client_rules').select('brand_id').eq('status', 'active').match(mine).order('id').range(a, b)),
  ])
  const of = (rows: Row[], id: unknown) => rows.filter(r => r.brand_id === id)
  return brands.map(b => ({
    id: b.id as string,
    name: b.name as string,
    readiness: brandReadiness({
      docKinds: of(docs, b.id).map(d => (d.kind as string) ?? 'other'),
      linkKinds: of(links, b.id).flatMap(l => (l.covers as string[]) ?? []),
      guidelineText: b.brand_guidelines as string | null,
      dna: (of(dna, b.id)[0] ?? null) as ReadinessInput['dna'],
      activeRules: of(rules, b.id).length,
      owners: Object.fromEntries(of(owners, b.id).map(o => [o.item, o.owner as string])),
    }),
  }))
}

export const toProduct = (r: Row): Product => ({
  id: r.id as string, name: r.name as string, url: (r.url as string) ?? null, price: (r.price as string) ?? null,
  photos: readPhotos(r.photos), points: readPoints(r.points),
})

export async function loadBrandSetup(db: Db, brandId: string): Promise<{ options: BrandOption[]; products: Product[]; competitors: Competitor[] }> {
  const [o, p, c] = await Promise.all([
    all((a, b) => db.from('brand_request_options').select('id, kind, name, body').eq('brand_id', brandId).order('created_at').order('id').range(a, b)),
    all((a, b) => db.from('brand_products').select('*').eq('brand_id', brandId).order('name').order('id').range(a, b)),
    all((a, b) => db.from('brand_competitors').select('id, name').eq('brand_id', brandId).order('created_at').order('id').range(a, b)),
  ])
  return { options: o as unknown as BrandOption[], products: p.map(toProduct), competitors: c as unknown as Competitor[] }
}

export interface RequestRow {
  id: string; brand_id: string; title: string; status: Status; ad_count: number | null; sizes: Size[]; due_date: string | null
  file_prefix: string | null; strategist_id: string | null; maker_id: string | null; lead_id: string | null; current_round: number
  sent_at: string | null; brief_sent_at: string | null; ads_sent_at: string | null; lead_passed_at: string | null; client_approved_by: string | null; done_at: string | null; created_at: string; updated_at: string
  brand: { id: string; name: string; website: string }
}
const HEAD = 'id, brand_id, title, status, ad_count, sizes, due_date, file_prefix, strategist_id, maker_id, lead_id, current_round, sent_at, brief_sent_at, ads_sent_at, lead_passed_at, client_approved_by, done_at, created_at, updated_at, brand:brands(id, name, website)'

const toHead = (r: Row): RequestRow => ({ ...(r as unknown as RequestRow), sizes: ((r.sizes as unknown[]) ?? []).filter(isSize) })

/** One row per request, with its counted progress. `brandIds` limits it to a client's brands. */
export async function loadRequests(db: Db, brandIds?: string[]): Promise<{ missing: true } | { missing: false; rows: (RequestRow & { approved: number; concepts: number; conceptsApproved: number })[] }> {
  try {
    const [rows, rounds, concepts] = await Promise.all([
      all((a, b) => { const q = db.from('creative_requests').select(HEAD); return (brandIds ? q.in('brand_id', brandIds) : q).order('updated_at', { ascending: false }).order('id').range(a, b) }),
      all((a, b) => db.from('creative_request_rounds').select('request_id, ad_id').eq('review', 'ok').is('client_review', null).order('id').range(a, b)),
      all((a, b) => db.from('creative_request_concepts').select('request_id, review').order('id').range(a, b)),
    ])
    const okAds = new Map<string, Set<string>>()
    for (const r of rounds) okAds.set(r.request_id as string, (okAds.get(r.request_id as string) ?? new Set()).add(r.ad_id as string))
    return {
      missing: false,
      rows: rows.map(r => {
        const mine = concepts.filter(c => c.request_id === r.id)
        return { ...toHead(r), approved: okAds.get(r.id as string)?.size ?? 0, concepts: mine.length, conceptsApproved: mine.filter(c => c.review === 'ok').length }
      }),
    }
  } catch (e) {
    if (isMissingTable(e as { code?: string })) return { missing: true }
    throw e
  }
}

export interface RequestDetail {
  request: RequestRow; answers: Answers; snapshot: Snapshot | null
  concepts: Concept[]; ads: Ad[]; comments: Comment[]; questions: Question[]
}

export async function loadRequest(db: Db, id: string): Promise<{ missing: boolean; detail: RequestDetail | null }> {
  const head = await db.from('creative_requests').select(`${HEAD}, answers, snapshot`).eq('id', id).maybeSingle()
  if (head.error) {
    if (isMissingTable(head.error)) return { missing: true, detail: null }
    throw new Error(head.error.message)
  }
  if (!head.data) return { missing: false, detail: null }
  const row = head.data as unknown as Row
  const of = (table: string, cols: string, order: string) =>
    all((a, b) => db.from(table).select(cols).eq('request_id', id).order(order).order('id').range(a, b))
  const [concepts, ads, rounds, files, comments, questions] = await Promise.all([
    of('creative_request_concepts', '*', 'n'),
    of('creative_request_ads', 'id, concept_id, version', 'version'),
    of('creative_request_rounds', 'id, ad_id, round, checks, lead_review, review, reviewed_at, client_review', 'round'),
    of('creative_request_files', 'round_id, size, path', 'size'),
    of('creative_request_comments', 'id, concept_id, round_id, body, author_id, author_name, from_client, pin, reply, reply_by, created_at', 'created_at'),
    of('creative_request_questions', 'id, question, answer, answered_by', 'created_at'),
  ])
  const list = concepts as unknown as Concept[]
  const nOf = new Map(list.map(c => [c.id, c.n]))
  const order = SIZES.map(s => s.id)
  const filesOf = (roundId: unknown): AdFile[] => files.filter(f => f.round_id === roundId && isSize(f.size))
    .map(f => ({ size: f.size as Size, path: f.path as string, url: publicUrl(f.path as string) }))
    .sort((a, b) => order.indexOf(a.size) - order.indexOf(b.size))
  return {
    missing: false,
    detail: {
      request: toHead(row),
      answers: readAnswers(row.answers),
      snapshot: (row.snapshot as Snapshot) ?? null,
      concepts: list,
      ads: ads.map(a => ({
        id: a.id as string, concept_id: a.concept_id as string, n: nOf.get(a.concept_id as string) ?? 0, version: a.version as Ad['version'],
        rounds: rounds.filter(r => r.ad_id === a.id).map(r => ({
          id: r.id as string, round: r.round as number, checks: readChecks(r.checks), lead: (r.lead_review as Review) ?? null, review: (r.review as Review) ?? null,
          reviewed_at: (r.reviewed_at as string) ?? null, client: r.client_review === 'fix' || r.client_review === 'reject' ? r.client_review as ClientReview : null, files: filesOf(r.id),
        })),
      })).sort((a, b) => a.n - b.n || a.version.localeCompare(b.version)),
      comments: comments.map(c => ({ ...c, pin: readPin(c.pin) })) as unknown as Comment[],
      questions: questions as unknown as Question[],
    },
  }
}
