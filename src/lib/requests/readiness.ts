// Is a brand ready for ads, and if not, what is missing? Pure, tested in model.test.ts.
//
// A file counts when it is LABELLED (brand_documents.kind) or when a shared
// client folder says it covers it (brand_asset_links.covers). brands.brand_guidelines
// is empty for every brand and brand_dna rows exist holding only a logo, so
// neither is taken at face value.

import { inSentence, type Gap } from './model'

export interface ReadinessInput {
  docKinds: string[]
  linkKinds: string[]
  guidelineText: string | null
  dna: { positioning?: string | null; core_value_prop?: string | null; research_markdown?: string | null; logo_url?: string | null; primary_font?: string | null } | null
  activeRules: number
  /** Who is getting each missing item: a person's id, or 'client'. */
  owners?: Record<string, string>
}
export interface ReadyItem extends Gap { required: boolean; ok: boolean; note: string; tab: string; owner: string }
export interface Readiness { ready: boolean; items: ReadyItem[]; missing: ReadyItem[] }

export function brandReadiness(x: ReadinessInput): Readiness {
  const has = (k: string) => x.docKinds.includes(k)
  const linked = (k: string) => x.linkKinds.includes(k)
  const other = x.docKinds.filter(k => k === 'other').length
  const unlabelled = other ? ` ${other} file${other === 1 ? ' has' : 's have'} no label and could be it.` : ''
  const where = (k: string) => (has(k) ? 'On file' : 'In the client’s shared folder')
  const file = (key: string, label: string, required: boolean, extra = false, extraNote = ''): Omit<ReadyItem, 'owner'> => {
    const ok = has(key) || linked(key) || extra
    return { key, label, file: key, required, ok, tab: 'files', note: ok ? (has(key) || linked(key) ? where(key) : extraNote) : `No file labelled ${inSentence(label)}.${unlabelled}` }
  }
  const dnaOk = !!(x.dna?.positioning?.trim() || x.dna?.core_value_prop?.trim() || x.dna?.research_markdown?.trim())
  const fonts = file('fonts', 'Fonts', false)
  if (!fonts.ok && x.dna?.primary_font) fonts.note = `We know the font is ${x.dna.primary_font}, but have no font file.`
  const items = [
    file('guidelines', 'Brand guidelines', true, !!x.guidelineText?.trim(), 'Written on the brand page'),
    { key: 'dna', label: 'Brand DNA', file: '', required: true, ok: dnaOk, tab: 'dna', note: dnaOk ? 'Filled in' : x.dna ? 'Started, but what the brand stands for is empty.' : 'Not started.' },
    file('logo', 'Logo', true, !!x.dna?.logo_url, 'On the brand DNA page'),
    file('product_images', 'Product photos', true),
    fonts,
    { key: 'rules', label: 'Client rules', file: '', required: false, ok: x.activeRules > 0, tab: 'feedback', note: x.activeRules ? `${x.activeRules} rule${x.activeRules === 1 ? '' : 's'}` : 'None written down.' },
  ].map(i => ({ ...i, owner: x.owners?.[i.key] ?? '' }))
  const missing = items.filter(i => !i.ok)
  return { ready: !missing.some(i => i.required), items, missing }
}

/** What has to be there before any work starts. */
export const mustHave = (r: Readiness): Gap[] =>
  r.missing.filter(i => i.required).map(({ key, label, file }) => ({ key, label, file }))
