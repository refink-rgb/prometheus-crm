'use client'
// Shared by the brief review and the ads review: approve or ask for changes,
// comments beside the work, and sending the review.

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { addComment } from '@/lib/requests/actions'
import { numberPins, type Comment, type Review } from '@/lib/requests/model'
import s from './requests.module.css'

type Result = { ok: true } | { ok: false; error: string }
export type About = { conceptId?: string; roundId?: string }
const LOST: Result = { ok: false, error: 'That didn’t save. Check your connection and try again.' }

/** Comments someone typed but hasn't posted. They go out with the review, so nothing typed is lost. */
export function useDrafts(requestId: string) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const about = useRef<Record<string, About>>({})
  const set = (key: string, a: About, text: string) => { about.current[key] = a; setDrafts(d => ({ ...d, [key]: text })) }
  const post = async (key: string): Promise<Result> => {
    const text = drafts[key]?.trim()
    if (!text) return { ok: true }
    const r = await addComment(requestId, about.current[key] ?? {}, text).catch(() => LOST)
    if (r.ok) setDrafts(d => ({ ...d, [key]: '' }))
    return r
  }
  const postAll = async (): Promise<Result> => {
    for (const key of Object.keys(drafts)) { const r = await post(key); if (!r.ok) return r }
    return { ok: true }
  }
  return { drafts, set, post, postAll }
}
export type Drafts = ReturnType<typeof useDrafts>

/** The wording and time are fixed to US Eastern, so server and browser print the same thing. */
export const when = (iso: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).format(new Date(iso)) + ' ET'

export function CommentList({ comments }: { comments: Comment[] }) {
  return <>{numberPins(comments).map(c => <div key={c.id} className={s.cm}>{c.n && <span className={s.num}>{c.n}</span>}<b>{c.author_name}</b> <span className={`${s.mu} ${s.sm}`}>{when(c.created_at)}</span><p className={s.pre}>{c.body}</p></div>)}</>
}

export function Comments({ id, about, comments, drafts, label = 'Comments', hint = 'Say what to change' }: { id: string; about: About; comments: Comment[]; drafts: Drafts; label?: string; hint?: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const post = async () => {
    setBusy(true); setError('')
    const r = await drafts.post(id)
    setBusy(false)
    if (r.ok) router.refresh(); else setError(r.error)
  }
  const text = drafts.drafts[id] ?? ''
  return (
    <div className={s.col}>
      <CommentList comments={comments} />
      <label className={s.field}><span>{label}</span><textarea value={text} maxLength={4000} placeholder={hint} onChange={e => drafts.set(id, about, e.target.value)} /></label>
      {error && <p className={s.bad} role="alert">{error}</p>}
      {text.trim() && <div><button type="button" className="btn-secondary" disabled={busy} onClick={() => void post()}>{busy ? 'Saving…' : 'Add comment'}</button></div>}
    </div>
  )
}

export function Verdict({ label, value, disabled, onPick }: { label: string; value: Review; disabled: boolean; onPick: (v: 'ok' | 'fix') => Promise<Result> }) {
  const router = useRouter()
  // Shows the click at once, and falls back to what is saved if saving fails.
  const [mine, setMine] = useState<Review>(null)
  const [error, setError] = useState('')
  const shown = mine ?? value
  const pick = async (v: 'ok' | 'fix') => {
    setMine(v); setError('')
    const r = await onPick(v).catch(() => LOST)
    if (r.ok) router.refresh(); else { setMine(null); setError(r.error) }
  }
  return (
    <div className={s.col}>
      <div className={s.optsRow} role="radiogroup" aria-label={label}>
        {([['ok', 'Approve'], ['fix', 'Needs changes']] as const).map(([v, t]) =>
          <label key={v} className={s.opt}><input type="radio" name={label} checked={shown === v} disabled={disabled} onChange={() => void pick(v)} />{t}</label>)}
      </div>
      {error && <p className={s.bad} role="alert">{error}</p>}
    </div>
  )
}

/** The bar at the bottom: how far along, and the button that hands the job on. */
export function SendBar({ progress, label, busyLabel = 'Sending…', before, onSend, disabled }: { progress: string; label: string; busyLabel?: string; before?: () => Promise<Result>; onSend: () => Promise<Result>; disabled?: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const send = async () => {
    setBusy(true); setError('')
    const first = before ? await before() : { ok: true as const }
    const r = first.ok ? await onSend().catch(() => LOST) : first
    // The refreshed page shows the next step; an error leaves everything as it was.
    if (!r.ok) setError(r.error)
    setBusy(false)
    router.refresh()
  }
  return (
    <div className={s.end}>
      <div><p className={s.mu}>{progress}</p>{error && <p className={s.bad} role="alert">{error}</p>}</div>
      <button type="button" className="btn-primary" disabled={busy || disabled} onClick={() => void send()}>{busy ? busyLabel : label}</button>
    </div>
  )
}
