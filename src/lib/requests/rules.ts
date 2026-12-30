// What a client has told us to always or never do. Server only.
//
// client_rules is where strict feedback from past jobs ends up: the team sorts
// every client comment into a rule or a one-off (Feedback tab on the brand), and
// each time the client says it again it is kept with their own words
// (client_rule_mentions). Notes clients leave on requests are read directly.

import type { SupabaseClient } from '@supabase/supabase-js'
import { RULES_FOR } from '@/lib/brands/profile'

export interface Rule { id: string; rule: string; times: number; quote: string; from: string }
export interface PastNote { id: string; body: string; from: string }
type Row = Record<string, unknown>

export async function loadRules(db: SupabaseClient, brandId: string, exceptRequest?: string): Promise<{ rules: Rule[]; past: PastNote[] }> {
  const [r, m, c] = await Promise.all([
    db.from('client_rules').select('id, rule').eq('brand_id', brandId).eq('status', 'active').in('area', RULES_FOR.creatives.filter(a => a !== 'video')).order('created_at'),
    db.from('client_rule_mentions').select('rule_id, quote, project:projects(name)').eq('brand_id', brandId).order('said_on', { ascending: false }).limit(1000),
    db.from('creative_request_comments').select('id, body, request:creative_requests!inner(id, title, brand_id)').eq('from_client', true).eq('request.brand_id', brandId).order('created_at', { ascending: false }).limit(60),
  ])
  for (const x of [r, m, c]) if (x.error) console.error('[requests] client rules:', x.error.message)
  const said = (m.data ?? []) as Row[]
  const rules = ((r.data ?? []) as Row[]).map(x => {
    const mine = said.filter(y => y.rule_id === x.id), last = mine.find(y => String(y.quote ?? '').trim())
    return { id: x.id as string, rule: x.rule as string, times: mine.length, quote: String(last?.quote ?? '').trim().slice(0, 240), from: (last?.project as { name?: string } | null)?.name ?? '' }
  })
  // What they repeat most is what they are strictest about.
  rules.sort((a, b) => b.times - a.times)
  const past = ((c.data ?? []) as Row[]).flatMap(x => {
    const q = x.request as { id: string; title: string }
    return q.id === exceptRequest ? [] : [{ id: x.id as string, body: x.body as string, from: q.title }]
  }).slice(0, 12)
  return { rules, past }
}
