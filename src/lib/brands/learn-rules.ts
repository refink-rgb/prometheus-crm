// Turns what a client just wrote into client rules, without anyone sorting it.
// Server only. Runs after the client's action has been answered, and never
// throws: a comment that couldn't be read stays where a person can still sort
// it (the brand's Feedback tab, or the notes beside the ads).

import { GoogleGenAI } from '@google/genai'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createNotifications } from '@/lib/notifications'
import { readChanges, readingPrompt, sameWords, type KnownRule, type RuleChange } from './rule-reading'

const MODEL = 'gemini-2.5-flash'

export interface ClientComment {
  text: string
  /** What they were looking at, e.g. "a static ad". */
  about: string
  projectId?: string
  projectCommentId?: string
  requestCommentId?: string
}
interface Tell { to: (string | null | undefined)[]; link: string }

async function activeRules(db: SupabaseClient, brandId: string): Promise<KnownRule[]> {
  const { data, error } = await db.from('client_rules').select('id, rule, area').eq('brand_id', brandId).eq('status', 'active').order('created_at').order('id')
  if (error) throw new Error(error.message)
  return data as KnownRule[]
}

async function ask(known: KnownRule[], comments: ClientComment[]): Promise<RuleChange[]> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set.')
  const res = await new GoogleGenAI({ apiKey }).models.generateContent({
    model: MODEL, contents: readingPrompt(known, comments), config: { responseMimeType: 'application/json', temperature: 0 },
  })
  return readChanges(res.text ?? '', known, comments.length)
}

/** Returns false when nothing could be read, so the caller can try again later. */
export async function learnRules(db: SupabaseClient, brandId: string, comments: ClientComment[], tell: Tell): Promise<boolean> {
  try {
    if (!comments.length) return true
    let known = await activeRules(db, brandId)
    let changes = await ask(known, comments)
    // Clients often send several comments in a row. If another one added a rule
    // while we were reading, read again so the same rule isn't added twice.
    for (let i = 0; i < 2 && changes.some(c => c.kind === 'new'); i++) {
      const latest = await activeRules(db, brandId)
      if (latest.every(r => known.some(k => k.id === r.id))) break
      known = latest
      changes = await ask(known, comments)
    }
    const added: KnownRule[] = [], news: { title: string; body: string }[] = []
    const now = new Date().toISOString()
    for (const c of changes) {
      let ruleId: string
      const twin = c.kind === 'new' ? added.find(a => sameWords(a.rule, c.rule)) : undefined
      if (twin) ruleId = twin.id
      else if (c.kind === 'new') {
        const { data, error } = await db.from('client_rules').insert({ brand_id: brandId, area: c.area, rule: c.rule, last_confirmed_at: now }).select('id').single()
        if (error) throw new Error(error.message)
        ruleId = data.id as string
        added.push({ id: ruleId, rule: c.rule, area: c.area })
        news.push({ title: 'New client rule', body: c.rule })
      } else {
        ruleId = c.ruleId
        // The old wording is kept in client_rule_history by the database.
        const { error } = await db.from('client_rules').update({ last_confirmed_at: now, ...(c.kind === 'changed' ? { rule: c.rule, area: c.area, updated_by: null } : {}) }).eq('id', ruleId)
        if (error) throw new Error(error.message)
        if (c.kind === 'changed') news.push({ title: 'The client changed a rule', body: c.rule })
      }
      const from = comments[c.comment]
      const { error } = await db.from('client_rule_mentions').insert({
        rule_id: ruleId, brand_id: brandId, source: 'review', quote: from.text.slice(0, 4000), said_on: now.slice(0, 10),
        ...(from.projectId ? { project_id: from.projectId } : {}),
        ...(from.projectCommentId ? { project_comment_id: from.projectCommentId } : {}),
        ...(from.requestCommentId ? { request_comment_id: from.requestCommentId } : {}),
      })
      if (error) throw new Error(error.message)
    }
    const to = [...new Set(tell.to)].filter(x => !!x) as string[]
    await createNotifications(to.flatMap(recipient_id => news.map(n => ({ recipient_id, actor_label: 'Client rules', type: 'client_feedback' as const, brand_id: brandId, ...n, link: tell.link }))))
    return true
  } catch (e) {
    console.error('[client rules] could not read new comments:', e instanceof Error ? e.message : e)
    return false
  }
}

/** Every client note on this brand's requests that hasn't been read yet, including any that failed before. */
export async function learnFromRequests(db: SupabaseClient, brandId: string, tell: Tell) {
  const { data: mine } = await db.from('creative_requests').select('id').eq('brand_id', brandId)
  const { data, error } = await db.from('creative_request_comments').update({ rules_read_at: new Date().toISOString() })
    .in('request_id', (mine ?? []).map(r => r.id)).eq('from_client', true).is('rules_read_at', null).select('id, body')
  if (error) { console.error('[client rules] finding new notes:', error.message); return }
  const ok = await learnRules(db, brandId, data.map(c => ({ text: c.body as string, about: 'a static ad', requestCommentId: c.id as string })), tell)
  if (ok || !data.length) return
  // Notes that did reach a rule before it failed stay read, so nothing is counted twice.
  const ids = data.map(c => c.id as string)
  const { data: done } = await db.from('client_rule_mentions').select('request_comment_id').in('request_comment_id', ids)
  const left = ids.filter(id => !done?.some(d => d.request_comment_id === id))
  if (left.length) await db.from('creative_request_comments').update({ rules_read_at: null }).in('id', left)
}
