/**
 * add-inspiration-ads: append reference ads to the inspiration library.
 *
 * Append only. It never edits or deletes a library record, never overwrites a
 * picture, and copies the index to _library/backups/ before writing it.
 *
 * The body must match a fingerprint already registered in
 * public.inspiration_batches, which the public keys cannot read or write.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2'

const BUCKET = 'ad-inspiration'
const INDEX = '_library/index.json'
const SOURCE = 'https://motionswipefile.blob.core.windows.net/'
const MAX_ADS = 300
const MAX_BYTES = 5_000_000
const KEY = /^[A-Za-z_]+\/[A-Za-z0-9_.-]+\.jpg$/

type Ad = Record<string, unknown> & { id: string; storage_key: string; _src: string; source_id: string }

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
})
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function savePicture(ad: Ad): Promise<string | null> {
  const res = await fetch(ad._src, { redirect: 'error', signal: AbortSignal.timeout(20_000) })
  if (!res.ok) return `picture HTTP ${res.status}`
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.length > MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 'not a usable JPEG'
  const { error } = await db.storage.from(BUCKET)
    .upload(ad.storage_key, bytes, { contentType: 'image/jpeg', upsert: false })
  // An earlier failed run may already have saved this picture.
  if (error && !/exists|duplicate/i.test(error.message)) return error.message
  return null
}

async function addBatch(ads: Ad[]) {
  const store = db.storage.from(BUCKET)
  const { data: file, error } = await store.download(INDEX)
  if (error || !file) throw new Error(`read index: ${error?.message}`)
  const library = JSON.parse(await file.text()) as Ad[]
  if (!Array.isArray(library) || library.length < 6000) throw new Error('index looks wrong; stopped')

  const ids = new Set(library.map(a => a.id))
  const keys = new Set(library.map(a => a.storage_key).filter(Boolean))
  const sources = new Set(library.map(a => a.source_id).filter(Boolean))
  const fresh = ads.filter(a => !ids.has(a.id) && !keys.has(a.storage_key) && !sources.has(a.source_id))

  const failed: { id: string; error: string }[] = []
  const saved: Ad[] = []
  for (let i = 0; i < fresh.length; i += 10) {
    await Promise.all(fresh.slice(i, i + 10).map(async ad => {
      const problem = await savePicture(ad).catch(e => String(e))
      if (problem) failed.push({ id: ad.id, error: problem })
      else saved.push(ad)
    }))
  }
  const skipped = ads.length - fresh.length
  if (!saved.length) return { added: 0, skipped, failed, total: library.length }

  const now = new Date().toISOString()
  const backup = `_library/backups/index.pre-trending-${now.replace(/[:.]/g, '-')}.json`
  const copied = await store.copy(INDEX, backup)
  if (copied.error) throw new Error(`backup: ${copied.error.message}`)

  const order = new Map(ads.map((a, i) => [a.id, i]))
  saved.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
  const next = [...library, ...saved.map(({ _src, ...ad }) => ({ ...ad, added_at: now }))]
  const written = await store.upload(INDEX, new Blob([JSON.stringify(next)], { type: 'application/json' }), {
    contentType: 'application/json', cacheControl: '300', upsert: true,
  })
  if (written.error) throw new Error(`write index: ${written.error.message}`)
  return { added: saved.length, skipped, failed, total: next.length, backup }
}

Deno.serve(async req => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' })
  const body = new Uint8Array(await req.arrayBuffer())
  if (body.length > MAX_BYTES) return reply(413, { error: 'Too large' })
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))]
    .map(b => b.toString(16).padStart(2, '0')).join('')

  const claim = await db.from('inspiration_batches')
    .update({ status: 'running', started_at: new Date().toISOString() })
    .eq('sha256', hash).eq('status', 'registered').select('sha256')
  if (claim.error) return reply(409, { error: 'Another batch is running' })
  if (!claim.data?.length) return reply(403, { error: 'Unknown batch' })

  const finish = (status: string, result: unknown) =>
    db.from('inspiration_batches')
      .update({ status, result, finished_at: new Date().toISOString() }).eq('sha256', hash)
  try {
    const ads = JSON.parse(new TextDecoder().decode(body)) as Ad[]
    const ok = Array.isArray(ads) && ads.length > 0 && ads.length <= MAX_ADS && ads.every(a =>
      /^[0-9a-f]{16}$/.test(a.id) && KEY.test(a.storage_key) && !!a.source_id && a._src?.startsWith(SOURCE))
    if (!ok) throw new Error('batch has a bad record')
    const result = await addBatch(ads)
    await finish('done', result)
    return reply(200, result)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    await finish('failed', { error })
    return reply(500, { error })
  }
})
