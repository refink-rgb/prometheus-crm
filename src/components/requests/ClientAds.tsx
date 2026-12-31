'use client'
// The client's review, a list like the creative review: each ad with every
// size together, and their comments on the right. A click on a picture drops a numbered pin there. The
// yes still covers the whole batch, and all comments go out together.

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { approveAsClient, askForChanges } from '@/lib/requests/client-actions'
import type { ClientAd, ClientView } from '@/lib/requests/client'
import { adCode, MAX_CLIENT_NOTES, numberPins, readPin, type Pin, type Size } from '@/lib/requests/model'
import Pics from './Pics'
import s from './requests.module.css'

interface Note { body: string; pin: Pin | null }
interface Work { notes: Record<string, Note[]>; fine: string[] }
const written = (l: Note[] | undefined) => (l ?? []).filter(n => n.body.trim())

/** What they wrote stays in this browser until it is sent, so a closed tab loses nothing. */
function readWork(key: string, ids: string[]): Work | null {
  try {
    const w = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Work> | null
    if (!w) return null
    return {
      notes: Object.fromEntries(ids.flatMap(i => (Array.isArray(w.notes?.[i]) ? [[i, w.notes[i].map(n => ({ body: String(n?.body ?? ''), pin: readPin(n?.pin) }))]] : []))),
      fine: Array.isArray(w.fine) ? w.fine.filter(i => ids.includes(i)) : [],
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
  const [{ notes, fine }, setWork] = useState<Work>({ notes: {}, fine: [] })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (readOnly) return
    const t = setTimeout(() => { const w = readWork(key, seen); if (w) setWork(w) }, 0)
    return () => clearTimeout(t)
    // Once, when the page opens. A new batch gets a new component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const change = (roundId: string, list: Note[], ok: boolean) => {
    setError('')
    setWork(w => {
      const next = { notes: { ...w.notes, [roundId]: list }, fine: [...w.fine.filter(x => x !== roundId), ...(ok ? [roundId] : [])] }
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* private window: it just isn't kept */ }
      return next
    })
  }
  const changed = ads.filter(a => written(notes[a.roundId]).length), looked = ads.filter(a => fine.includes(a.roundId) || changed.includes(a)).length
  const send = async () => {
    const silent = ads.find(a => notes[a.roundId]?.some(n => n.pin && !n.body.trim()))
    if (silent) {
      const code = adCode(silent.n, silent.version)
      document.getElementById(`ad${code}`)?.scrollIntoView({ block: 'start' })
      setError(`You dropped a pin on ad ${code}. Write what to change there, or remove the pin.`)
      return
    }
    setBusy(true); setError('')
    const r = await (changed.length ? askForChanges(id, seen, Object.fromEntries(changed.map(a => [a.roundId, written(notes[a.roundId])]))) : approveAsClient(id, seen)).catch(() => ({ ok: false as const, error: 'That didn’t send. Check your connection and try again.' }))
    if (r.ok) { try { localStorage.removeItem(key) } catch { /* nothing was kept */ } router.refresh() } else setError(r.error)
    setBusy(false)
  }
  return (
    <div className={s.col16}>
      {ads.map(ad => <Row key={ad.roundId} ad={ad} sizes={view.sizes} readOnly={readOnly} list={notes[ad.roundId] ?? []} fine={fine.includes(ad.roundId)} onChange={(l, ok) => change(ad.roundId, l, ok)} />)}
      {!readOnly && <div className={s.end}>
        <div><p className={s.mu}>{changed.length ? `You want changes to ${changed.length} of ${ads.length} ads. They come back to you together when they’re ready.` : looked === ads.length ? 'You’ve looked at every ad.' : looked ? `You’ve looked at ${looked} of ${ads.length} ads.` : 'Happy with all of them? Approve them together.'}</p>{error && <p className={s.bad} role="alert">{error}</p>}</div>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : changed.length ? `Ask for changes to ${changed.length} ad${changed.length === 1 ? '' : 's'}` : ads.length === 1 ? 'Approve the ad' : `Approve all ${ads.length} ads`}</button>
      </div>}
    </div>
  )
}

/** One ad in the list: its pictures, and the client's comments on the right. */
function Row({ ad, sizes, readOnly, list, fine, onChange }: { ad: ClientAd; sizes: Size[]; readOnly: boolean; list: Note[]; fine: boolean; onChange: (list: Note[], fine: boolean) => void }) {
  const boxes = useRef<HTMLDivElement>(null)
  const code = adCode(ad.n, ad.version), shown = list.length ? list : [{ body: '', pin: null }]
  const marks = numberPins(shown), before = numberPins(ad.asked), hasPins = marks.some(m => m.n), full = shown.length >= MAX_CLIENT_NOTES
  const add = (pin: Pin | null) => {
    // An empty box takes the pin. So a second click before writing moves it.
    const blank = shown.findIndex(n => !n.body.trim()), i = blank < 0 ? shown.length : blank
    if (blank < 0 && full) return
    onChange(blank < 0 ? [...shown, { body: '', pin }] : shown.map((n, j) => (j === i ? { ...n, pin } : n)), false)
    setTimeout(() => boxes.current?.querySelectorAll('textarea')[i]?.focus({ preventScroll: true }), 0)
  }
  return (
    <article id={`ad${code}`} className={s.review} data-state={written(list).length ? 'fix' : fine ? 'ok' : undefined}>
      <div className={s.col}>
        <h3>Ad {code}</h3>
        <Pics files={ad.files} sizes={sizes} code={code} tall pins={hasPins ? marks : before} onPin={readOnly ? undefined : add} />
      </div>
      <div className={s.side}>
        {ad.asked.length > 0 && <div className={s.quote}><b>You asked for</b>{before.map((c, i) => <p key={i} className={s.pre}>{c.n && !hasPins && <span className={s.num}>{c.n}</span>}{c.body}</p>)}</div>}
        {readOnly ? <p className={s.mu}>The client writes their comments here.</p> : <>
          <h4>What should change?</h4>
          <div className={s.col16} ref={boxes}>{marks.map((n, i) => <div key={i} className={s.noteBox}>
            {(list.length > 1 || n.pin || n.body) && <div className={s.spread}>{n.n ? <span><span className={s.num}>{n.n}</span>On the {n.pin?.size} picture</span> : <span className={s.mu}>About the whole ad</span>}
              <button type="button" className={s.link} aria-label={`Remove comment ${i + 1}`} onClick={() => onChange(shown.filter((_, j) => j !== i), false)}>Remove</button></div>}
            <textarea aria-label={`Comment ${i + 1} on ad ${code}`} value={n.body} maxLength={4000} placeholder={n.pin ? 'What should change here?' : 'Write a comment, or click the picture to drop a pin'} onChange={e => onChange(shown.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)), false)} />
          </div>)}</div>
          {full ? <p className={s.mu}>That’s the most comments one ad can have. Add the rest to one you already wrote.</p>
            : shown.every(n => n.body.trim()) && <div><button type="button" className={s.link} onClick={() => add(null)}>+ Add another comment</button></div>}
          {!shown.some(n => n.body.trim() || n.pin) && <div className={s.sideEnd}><button type="button" className="btn-secondary" aria-pressed={fine} onClick={() => onChange([], !fine)}>{fine ? <b className={s.good}>✓ Looks good</b> : 'Looks good'}</button></div>}
        </>}
      </div>
    </article>
  )
}
