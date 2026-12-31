'use client'
// The client's review, a list like the creative review: each ad with every
// size together, and their comments on the right. A click on a picture drops a numbered pin there. The
// yes still covers the whole batch, and everything goes out together. Asking for
// changes and rejecting both need words, so nobody has to guess what was wrong.

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { approveAsClient, askForChanges } from '@/lib/requests/client-actions'
import type { ClientAd, ClientView } from '@/lib/requests/client'
import { adCode, type ClientReview, MAX_CLIENT_NOTES, numberPins, readPin, REJECT_WORDS, words, type Pin, type Size } from '@/lib/requests/model'
import Pics from './Pics'
import s from './requests.module.css'

interface Note { body: string; pin: Pin | null }
type Mark = 'ok' | ClientReview
interface Work { notes: Record<string, Note[]>; marks: Record<string, Mark> }
const MARKS: [Mark, string][] = [['ok', 'Approve'], ['fix', 'Needs changes'], ['reject', 'Reject']]
const written = (l: Note[] | undefined) => (l ?? []).filter(n => n.body.trim())

/** What they wrote stays in this browser until it is sent, so a closed tab loses nothing. */
function readWork(key: string, ids: string[]): Work | null {
  try {
    const w = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Work> | null
    if (!w) return null
    return {
      notes: Object.fromEntries(ids.flatMap(i => (Array.isArray(w.notes?.[i]) ? [[i, w.notes[i].map(n => ({ body: String(n?.body ?? ''), pin: readPin(n?.pin) }))]] : []))),
      marks: Object.fromEntries(ids.flatMap(i => { const m = MARKS.find(([v]) => v === w.marks?.[i]); return m ? [[i, m[0]]] : [] })),
    }
  } catch { return null }
}

export default function ClientAds({ id, view, readOnly }: { id: string; view: ClientView; readOnly: boolean }) {
  if (view.status !== 'client_review') return <div className={s.finals}>{view.ads.map(ad => { const code = adCode(ad.n, ad.version); return (
    <article key={ad.roundId} className={`card ${s.col}`} style={{ padding: 16 }}><h3>Ad {code}</h3><Pics files={ad.files} sizes={view.sizes} code={code} /></article>) })}</div>
  return <Review id={id} view={view} readOnly={readOnly} />
}

function Review({ id, view, readOnly }: { id: string; view: ClientView; readOnly: boolean }) {
  const router = useRouter()
  const { ads } = view, seen = ads.map(a => a.roundId), key = `client-review:${id}:${view.round}`
  const [{ notes, marks }, setWork] = useState<Work>({ notes: {}, marks: {} })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (readOnly) return
    const t = setTimeout(() => { const w = readWork(key, seen); if (w) setWork(w) }, 0)
    return () => clearTimeout(t)
    // Once, when the page opens. A new batch gets a new component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const change = (roundId: string, list: Note[], mark: Mark | undefined) => {
    setError('')
    setWork(w => {
      const next: Work = { notes: { ...w.notes, [roundId]: list }, marks: { ...w.marks } }
      if (mark) next.marks[roundId] = mark; else delete next.marks[roundId]
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* private window: it just isn't kept */ }
      return next
    })
  }
  // Writing a comment is asking for a change, whether or not they also clicked it.
  const markOf = (a: ClientAd): Mark | undefined => (marks[a.roundId] === 'reject' ? 'reject' : written(notes[a.roundId]).length ? 'fix' : marks[a.roundId])
  const back = ads.filter(a => { const m = markOf(a); return m === 'fix' || m === 'reject' }), looked = ads.filter(markOf).length
  const rejected = back.filter(a => markOf(a) === 'reject').length, fixes = back.length - rejected
  const count = (n: number) => `${n} ad${n === 1 ? '' : 's'}`
  const send = async () => {
    const pinOnly = (a: ClientAd) => notes[a.roundId]?.some(n => n.pin && !n.body.trim())
    const thin = (a: ClientAd) => markOf(a) === 'reject' && words(written(notes[a.roundId]).map(n => n.body).join(' ')) < REJECT_WORDS
    const silent = ads.find(a => pinOnly(a) || (back.includes(a) && !written(notes[a.roundId]).length) || thin(a))
    if (silent) {
      const code = adCode(silent.n, silent.version)
      document.getElementById(`ad${code}`)?.scrollIntoView({ block: 'start' })
      setError(thin(silent) ? `You rejected ad ${code}. Write why in at least ${REJECT_WORDS} words, so we know what to do differently.`
        : pinOnly(silent) ? `You dropped a pin on ad ${code}. Write what to change there, or remove the pin.` : `Write what to change in ad ${code}.`)
      return
    }
    setBusy(true); setError('')
    const r = await (back.length ? askForChanges(id, seen, Object.fromEntries(back.map(a => [a.roundId, { reject: markOf(a) === 'reject', notes: written(notes[a.roundId]) }]))) : approveAsClient(id, seen)).catch(() => ({ ok: false as const, error: 'That didn’t send. Check your connection and try again.' }))
    if (r.ok) { try { localStorage.removeItem(key) } catch { /* nothing was kept */ } router.refresh() } else setError(r.error)
    setBusy(false)
  }
  return (
    <div className={s.col16}>
      {ads.map(ad => <Row key={ad.roundId} ad={ad} sizes={view.sizes} readOnly={readOnly} list={notes[ad.roundId] ?? []} mark={markOf(ad)} onChange={(l, m) => change(ad.roundId, l, m)} />)}
      {!readOnly && <div className={s.end}>
        <div><p className={s.mu}>{back.length ? `You’re sending back ${back.length} of ${ads.length} ads. They come back to you together when they’re ready.` : looked === ads.length ? 'You’ve looked at every ad.' : looked ? `You’ve looked at ${looked} of ${ads.length} ads.` : 'Happy with all of them? Approve them together.'}</p>{error && <p className={s.bad} role="alert">{error}</p>}</div>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : back.length ? (!rejected ? `Ask for changes to ${count(fixes)}` : !fixes ? `Reject ${count(rejected)}` : `Ask for changes to ${count(fixes)}, reject ${rejected}`) : ads.length === 1 ? 'Approve the ad' : `Approve all ${ads.length} ads`}</button>
      </div>}
    </div>
  )
}

/** One ad in the list: its pictures, and the client's comments on the right. */
function Row({ ad, sizes, readOnly, list, mark, onChange }: { ad: ClientAd; sizes: Size[]; readOnly: boolean; list: Note[]; mark: Mark | undefined; onChange: (list: Note[], mark: Mark | undefined) => void }) {
  const boxes = useRef<HTMLDivElement>(null)
  const code = adCode(ad.n, ad.version), shown = list.length ? list : [{ body: '', pin: null }]
  const marks = numberPins(shown), before = numberPins(ad.asked), hasPins = marks.some(m => m.n), full = shown.length >= MAX_CLIENT_NOTES
  const said = written(list).length > 0, keep = mark === 'ok' ? undefined : mark
  const add = (pin: Pin | null) => {
    // An empty box takes the pin. So a second click before writing moves it.
    const blank = shown.findIndex(n => !n.body.trim()), i = blank < 0 ? shown.length : blank
    if (blank < 0 && full) return
    onChange(blank < 0 ? [...shown, { body: '', pin }] : shown.map((n, j) => (j === i ? { ...n, pin } : n)), keep)
    setTimeout(() => boxes.current?.querySelectorAll('textarea')[i]?.focus({ preventScroll: true }), 0)
  }
  return (
    <article id={`ad${code}`} className={s.review} data-state={mark}>
      <div className={s.col}>
        <h3>Ad {code}</h3>
        <Pics files={ad.files} sizes={sizes} code={code} tall pins={hasPins ? marks : before} onPin={readOnly ? undefined : add} />
      </div>
      <div className={s.side}>
        {ad.asked.length > 0 && <div className={s.quote}><b>{ad.rejected ? 'You rejected the last one' : 'You asked for'}</b>{before.map((c, i) => <div key={i} className={s.cm}><p className={s.pre}>{c.n && !hasPins && <span className={s.num}>{c.n}</span>}{c.body}</p>{c.reply && <p className={`${s.pre} ${s.reply}`}><b>Our reply:</b> {c.reply}</p>}</div>)}</div>}
        {readOnly ? <p className={s.mu}>The client writes their comments here.</p> : <>
          <div className={s.col} role="radiogroup" aria-label={`Your answer on ad ${code}`}>
            <div className={s.marks}>{MARKS.map(([v, t]) => <label key={v}><input type="radio" name={`mark-${ad.roundId}`} checked={mark === v} disabled={v === 'ok' && said} onChange={() => onChange(v === 'ok' ? [] : list, v)} />{t}</label>)}</div>
            {said && <p className={`${s.mu} ${s.sm}`}>To approve this ad, remove your comments first.</p>}
          </div>
          {mark !== 'ok' && <><h4>{mark === 'reject' ? 'Why doesn’t this ad work? (required)' : mark === 'fix' ? 'What should change? (required)' : 'What should change?'}</h4>
          <div className={s.col16} ref={boxes}>{marks.map((n, i) => <div key={i} className={s.noteBox}>
            {(list.length > 1 || n.pin || n.body) && <div className={s.spread}>{n.n ? <span><span className={s.num}>{n.n}</span>On the {n.pin?.size} picture</span> : <span className={s.mu}>About the whole ad</span>}
              <button type="button" className={s.link} aria-label={`Remove comment ${i + 1}`} onClick={() => onChange(shown.filter((_, j) => j !== i), keep)}>Remove</button></div>}
            <textarea aria-label={`Comment ${i + 1} on ad ${code}`} value={n.body} maxLength={4000} placeholder={mark === 'reject' ? 'Say what is wrong with it, so the next one is better' : n.pin ? 'What should change here?' : 'Write a comment, or click the picture to drop a pin'} onChange={e => onChange(shown.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)), keep)} />
          </div>)}</div>
          {full ? <p className={s.mu}>That’s the most comments one ad can have. Add the rest to one you already wrote.</p>
            : shown.every(n => n.body.trim()) && <div><button type="button" className={s.link} onClick={() => add(null)}>+ Add another comment</button></div>}</>}
        </>}
      </div>
    </article>
  )
}
