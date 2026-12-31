'use server'
// The client's answer to a batch of ads. Each action checks who is signed in
// and that the request belongs to one of their brands.

import { createHash } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { isUuid } from '@/lib/brand-docs'
import { learnFromRequests } from '@/lib/brands/learn-rules'
import { createNotifications } from '@/lib/notifications'
import { createServiceClient } from '@/lib/supabase/service'
import { clientView } from './client'
import { clientUser } from './client-access'
import { MAX_CLIENT_NOTES, readPin, REJECT_WORDS, words, type Pin } from './model'
import { loadRequest, type RequestDetail } from './server'

type Result = { ok: true } | { ok: false; error: string }
const no = (error: string): Result => ({ ok: false, error })
const MOVED = no('These ads have changed since you opened the page. Reload it to see the latest.')
const LOST = no('That didn’t save. Please try again.')
const now = () => new Date().toISOString()

/** The open request, if it is this client's and they are looking at the same ads we have now. */
async function answering(id: string, seen: unknown) {
  const me = await clientUser()
  if (!me || !isUuid(id)) return null
  const db = createServiceClient()
  const { detail: d } = await loadRequest(db, id)
  if (!d || !me.brandIds.includes(d.request.brand_id) || d.request.status !== 'client_review') return null
  const ids = clientView(d).ads.map(a => a.roundId)
  if (!Array.isArray(seen) || ids.length !== d.ads.length || seen.length !== ids.length || !ids.every(x => seen.includes(x))) return null
  return { me, db, d, ids }
}

async function tellTeam({ request: r }: RequestDetail, name: string, title: string) {
  const to = [...new Set([r.strategist_id, r.lead_id, r.maker_id])].filter(x => x !== null)
  await createNotifications(to.map(recipient_id => ({ recipient_id, actor_label: name, type: 'client_feedback' as const, brand_id: r.brand_id, title, body: r.title || r.brand.name, link: `/requests/${r.id}` })))
}
const refresh = (id: string) => { for (const p of ['/client', `/client/${id}`, '/requests', `/requests/${id}`]) revalidatePath(p) }

export async function approveAsClient(id: string, seen: string[]): Promise<Result> {
  const a = await answering(id, seen)
  if (!a) return MOVED
  const { data, error } = await a.db.from('creative_requests').update({ status: 'done', client_approved_by: a.me.name, done_at: now(), updated_at: now() })
    .eq('id', id).eq('status', 'client_review').eq('current_round', a.d.request.current_round).select('id')
  if (error) { console.error('[requests] client approval:', error.message); return LOST }
  if (!data?.length) return MOVED
  await tellTeam(a.d, a.me.name, 'The client approved the ads')
  refresh(id)
  return { ok: true }
}

/** The same note always gets the same id, so sending twice can't add it twice. */
const noteId = (roundId: string, i: number) => {
  const h = createHash('sha256').update(`client:${roundId}${i ? `:${i}` : ''}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export async function askForChanges(id: string, seen: string[], answers: Record<string, { reject: boolean; notes: { body: string; pin: Pin | null }[] }>): Promise<Result> {
  const a = await answering(id, seen)
  if (!a) return MOVED
  const { me, db, d, ids } = a
  const asked = ids.flatMap(roundId => {
    const answer = answers && typeof answers === 'object' ? answers[roundId] : null
    if (!answer) return []
    const list: unknown = answer.notes
    const said = (Array.isArray(list) ? list : []).slice(0, MAX_CLIENT_NOTES).flatMap((v: { body?: unknown; pin?: unknown } | null) => {
      const body = typeof v?.body === 'string' ? v.body.trim().slice(0, 4000) : ''
      return body ? [{ body, pin: readPin(v?.pin) }] : []
    })
    return [{ roundId, said, reject: answer.reject === true }]
  })
  const silent = asked.find(x => !x.said.length)
  if (silent) return no('Write what to change in each ad.')
  if (asked.some(x => x.reject && words(x.said.map(c => c.body).join(' ')) < REJECT_WORDS)) return no(`Write why you rejected each ad, in at least ${REJECT_WORDS} words.`)
  if (!asked.length) return no('Write what to change under at least one ad.')
  const round = d.request.current_round, at = Date.now()
  // An earlier try that failed halfway may have left comments they have since removed.
  const keep = asked.flatMap(x => x.said.map((_, i) => noteId(x.roundId, i)))
  const old = await db.from('creative_request_comments').delete().eq('from_client', true).in('round_id', ids).not('id', 'in', `(${keep.join()})`)
  if (old.error) { console.error('[requests] client changes:', old.error.message); return LOST }
  // Everything before the status change can be repeated safely. The change itself happens once.
  const next = await db.from('creative_request_rounds').upsert(
    asked.map(x => ({ request_id: id, ad_id: d.ads.find(ad => ad.rounds.some(r => r.id === x.roundId))!.id, round: round + 1 })), { onConflict: 'ad_id,round', ignoreDuplicates: true })
  const said = next.error ? next : await db.from('creative_request_comments').upsert(
    asked.flatMap(x => x.said.map((c, i) => ({ id: noteId(x.roundId, i), request_id: id, round_id: x.roundId, body: c.body, pin: c.pin, author_name: `${me.name} (client)`, from_client: true, created_at: new Date(at + i).toISOString() }))))
  if (said.error) { console.error('[requests] client changes:', said.error.message); return LOST }
  const { data, error } = await db.from('creative_requests').update({ status: 'making', current_round: round + 1, updated_at: now() })
    .eq('id', id).eq('status', 'client_review').eq('current_round', round).select('id')
  if (error) { console.error('[requests] client changes:', error.message); return LOST }
  if (!data?.length) return MOVED
  const rejected = asked.filter(x => x.reject).length, fixes = asked.length - rejected
  for (const [review, n] of [['fix', fixes], ['reject', rejected]] as const) {
    if (!n) continue
    const mark = await db.from('creative_request_rounds').update({ client_review: review }).in('id', asked.filter(x => x.reject === (review === 'reject')).map(x => x.roundId))
    if (mark.error) console.error('[requests] marking what the client sent back:', mark.error.message)
  }
  after(() => learnFromRequests(db, d.request.brand_id, { to: [d.request.strategist_id, d.request.lead_id, d.request.maker_id], link: `/requests/${id}` }))
  await tellTeam(d, me.name, `The client ${[fixes && `wants changes to ${fixes} ad${fixes === 1 ? '' : 's'}`, rejected && `rejected ${rejected} ad${rejected === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}`)
  refresh(id)
  return { ok: true }
}
