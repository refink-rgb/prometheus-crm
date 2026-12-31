'use client'
// Shared by the brief review and the ads review: approve or ask for changes,
// comments beside the work, and sending the review.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { addComment, replyToComment } from '@/lib/requests/actions'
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

/** `reply` puts a box under a comment. Without it, a reply that was written is shown. */
export function CommentList({ comments, reply }: { comments: Comment[]; reply?: (c: Comment) => ReactNode }) {
  return <>{numberPins(comments).map(c => <div key={c.id} className={s.cm}>{c.n && <span className={s.num}>{c.n}</span>}<b>{c.author_name}</b> <span className={`${s.mu} ${s.sm}`}>{when(c.created_at)}</span><p className={s.pre}>{c.body}</p>{reply?.(c) ?? (c.reply && <p className={`${s.pre} ${s.reply}`}><b>{c.reply_by ?? 'Reply'}:</b> {c.reply}</p>)}</div>)}</>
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

/** The maker's answer to one comment. Saved when they leave the box, and before the work is sent. */
export function Reply({ requestId, c, onSaving }: { requestId: string; c: Comment; onSaving: (p: Promise<Result>) => void }) {
  const router = useRouter()
  const [text, setText] = useState(c.reply ?? '')
  const [state, setState] = useState<'' | 'saving' | 'saved'>(c.reply ? 'saved' : '')
  const [error, setError] = useState('')
  const last = useRef(c.reply ?? ''), line = useRef<Promise<unknown>>(Promise.resolve())
  const save = () => {
    const body = text.trim()
    if (body === last.current) return
    last.current = body
    setState('saving'); setError('')
    const next: Promise<Result> = line.current.then(() => replyToComment(requestId, c.id, body)).catch(() => ({ ok: false as const, error: 'Your reply wasn’t saved. Check your connection and try again.' }))
    line.current = next; onSaving(next)
    void next.then(r => {
      if (last.current !== body) return
      if (r.ok) { setState(body ? 'saved' : ''); router.refresh() } else { last.current = '\0'; setState(''); setError(r.error) }
    })
  }
  return (
    <div className={s.reply}>
      <textarea rows={2} aria-label={`Reply to: ${c.body.slice(0, 80)}`} value={text} maxLength={2000} placeholder={c.from_client ? 'What did you change? The client sees this reply.' : 'What did you change?'} onChange={e => { setText(e.target.value); setState('') }} onBlur={save} />
      <span role="status" className={`${s.sm} ${state === 'saved' ? s.good : s.mu}`}>{state === 'saved' ? '✓ Replied and marked as addressed' : state === 'saving' ? 'Saving…' : ''}</span>
      {error && <p className={s.bad} role="alert">{error}</p>}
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

/** Asked in a pop-up when `onSend` answers that it needs a yes first. */
interface Confirm { title: string; body: (n: number) => string; yes: string; onYes: () => Promise<Result> }

/** The bar at the bottom: how far along, and the button that hands the job on. */
export function SendBar({ progress, label, busyLabel = 'Sending…', before, onSend, confirm, disabled }: { progress: string; label: string; busyLabel?: string; before?: () => Promise<Result>; onSend: () => Promise<Result & { confirm?: number }>; confirm?: Confirm; disabled?: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(0)
  const pop = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (asking) pop.current?.showModal() }, [asking])
  const send = async (go: () => Promise<Result & { confirm?: number }>) => {
    setBusy(true); setError('')
    const first = before ? await before() : { ok: true as const }
    const r: Result & { confirm?: number } = first.ok ? await go().catch(() => LOST) : first
    if (confirm && r.confirm) { setAsking(r.confirm); setBusy(false); return }
    // The refreshed page shows the next step; an error leaves everything as it was.
    if (!r.ok) setError(r.error)
    setBusy(false)
    router.refresh()
  }
  return (
    <div className={s.end}>
      <div><p className={s.mu}>{progress}</p>{error && <p className={s.bad} role="alert">{error}</p>}</div>
      <button type="button" className="btn-primary" disabled={busy || disabled} onClick={() => void send(onSend)}>{busy ? busyLabel : label}</button>
      {confirm && asking > 0 && <dialog ref={pop} className={s.ask} aria-label={confirm.title} onClose={() => setAsking(0)}>
        <h3>{confirm.title}</h3><p>{confirm.body(asking)}</p>
        <div className={s.rowx}><button type="button" className="btn-primary" onClick={() => { pop.current?.close(); void send(confirm.onYes) }}>{confirm.yes}</button><button type="button" className="btn-secondary" onClick={() => pop.current?.close()}>Not yet</button></div>
      </dialog>}
    </div>
  )
}
