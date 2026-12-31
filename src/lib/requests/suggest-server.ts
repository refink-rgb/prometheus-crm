// Finds ads for a request: suggestions from the library, and "Pick for me".
// Server only. The matching itself is in suggest.ts.

import { GoogleGenAI } from '@google/genai'
import type { SupabaseClient } from '@supabase/supabase-js'
import { library, sameName, type AdRecord } from '@/lib/creative/library'
import { readAnswers, RECENT_DAYS, type Answers, type Competitor } from './model'
import { loadBrandSetup } from './server'
import { readSuggestions, shortlist, suggestPrompt, type Ask, type Suggestion } from './suggest'

const MODEL = 'gemini-2.5-flash'
const SHORT = 120

export interface Job { requestId: string; brand: { id: string; name: string }; ask: Ask; competitors: Competitor[]; used: Set<string> }

/** Reads what the suggestions depend on. The answers come from the form, because the last ones may not be saved yet. */
export async function readJob(db: SupabaseClient, requestId: string, brand: { id: string; name: string }, a: Answers): Promise<Job> {
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString()
  const [setup, past] = await Promise.all([
    loadBrandSetup(db, brand.id),
    db.from('creative_requests').select('answers').eq('brand_id', brand.id).neq('id', requestId).neq('status', 'draft').gte('sent_at', since).order('sent_at', { ascending: false }).limit(500),
  ])
  if (past.error) throw new Error(past.error.message)
  const option = (id: string) => { const o = setup.options.find(x => x.id === id); return o ? `${o.name}: ${o.body}` : '' }
  return {
    requestId, brand, competitors: setup.competitors,
    used: new Set(past.data.flatMap(r => readAnswers(r.answers).picks.map(p => p.id))),
    ask: {
      brand: brand.name, audience: option(a.audienceId), angle: option(a.angleId), tone: option(a.toneId), theme: a.theme,
      offer: a.offerMode === 'offer' ? a.offer : '',
      products: setup.products.filter(p => a.productIds.includes(p.id)).map(p => `${p.name}: ${p.points.map(x => `${x.feature}, ${x.benefit}`).join('. ')}`),
    },
  }
}
/** Without a product, an audience or an angle there is nothing to match on. */
export const canSuggest = (ask: Ask) => !!(ask.products.length || ask.audience || ask.angle)

/** Library ads that fit, best first. Leaves out the brand's and its competitors' own ads, which have their own place in the form. */
export async function suggest(job: Job, skip: Set<string>, count: number): Promise<Suggestion[]> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set.')
  const elsewhere = new Set([job.brand, ...job.competitors].map(b => sameName(b.name)).filter(Boolean))
  const ads = shortlist((await library()).filter(x => !skip.has(x.id) && !job.used.has(x.id) && !elsewhere.has(sameName(x.brand))), job.ask, SHORT)
  if (!ads.length) return []
  const res = await new GoogleGenAI({ apiKey }).models.generateContent({
    model: MODEL, contents: suggestPrompt(job.ask, ads, count),
    config: { responseMimeType: 'application/json', temperature: 0.4, abortSignal: AbortSignal.timeout(50_000) },
  })
  const found = readSuggestions(res.text ?? '', ads, count)
  if (!found.length) throw new Error('no usable suggestions')
  return found
}

/** Each competitor's library ads, closest to the request first. */
export async function competitorAds(job: Job, skip: Set<string>): Promise<AdRecord[][]> {
  const ads = (await library()).filter(x => !skip.has(x.id) && !job.used.has(x.id))
  return job.competitors.map(c => sameName(c.name)).filter(Boolean).map(name => {
    const theirs = ads.filter(x => sameName(x.brand) === name)
    return [...new Set([...shortlist(theirs, job.ask, theirs.length), ...theirs])]
  })
}
