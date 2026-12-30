'use client'
// The client's review: every ad in the batch, one yes for all of them, or a
// note under the ads they want changed, with an optional spot on the picture.

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { approveAsClient, askForChanges } from '@/lib/requests/client-actions'
import type { ClientView } from '@/lib/requests/client'
import { adCode, type Pin } from '@/lib/requests/model'
import Pics from './Pics'
import s from './requests.module.css'

type Note = { body: string; pin: Pin | null }
const NONE: Note = { body: '', pin: null }

export default function ClientAds({ id, view, readOnly }: { id: string; view: ClientView; readOnly: boolean }) {
  const router = useRouter()
  const [notes, setNotes] = useState<Record<string, Note>>({})
  const [marking, setMarking] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const open = view.status === 'client_review' && !readOnly
  const changes = Object.values(notes).filter(n => n.body.trim()).length
  const silent = view.ads.find(a => notes[a.roundId]?.pin && !notes[a.roundId].body.trim())
  const seen = view.ads.map(a => a.roundId)
  const put = (roundId: string, patch: Partial<Note>) => { setError(''); setNotes(n => ({ ...n, [roundId]: { ...NONE, ...n[roundId], ...patch } })) }
  const send = async () => {
    if (silent) { setError(`You marked a spot on ad ${adCode(silent.n, silent.version)}. Write what to change there, or remove the mark.`); return }
    setBusy(true); setError('')
    const r = await (changes ? askForChanges(id, seen, notes) : approveAsClient(id, seen)).catch(() => ({ ok: false as const, error: 'That didn’t send. Check your connection and try again.' }))
    if (r.ok) router.refresh(); else setError(r.error)
    setBusy(false)
  }
  return (
    <div className={s.col16}>
      <div className={s.finals}>{view.ads.map(ad => { const code = adCode(ad.n, ad.version), n = notes[ad.roundId] ?? NONE, on = marking === ad.roundId; return (
        <article key={ad.roundId} className={`card ${s.col}`} style={{ padding: 16 }}>
          <h3>Ad {code}</h3>
          <Pics files={ad.files} sizes={view.sizes} code={code} pin={n.pin ?? (view.status === 'client_review' ? ad.asked?.pin : null)} onPin={on ? pin => { put(ad.roundId, { pin }); setMarking('') } : undefined} />
          {view.status === 'client_review' && ad.asked && <div className={s.quote}><b>You asked for</b><p className={s.pre}>{ad.asked.body}</p></div>}
          {open && <><label className={s.field}><span>What should change?</span><textarea value={n.body} maxLength={4000} placeholder="Leave empty if you’re happy with this ad" onChange={e => put(ad.roundId, { body: e.target.value })} /></label>
            <div className={s.rowx}><button type="button" className={s.link} aria-pressed={on} onClick={() => setMarking(on ? '' : ad.roundId)}>{on ? 'Click the spot on the picture, or cancel' : n.pin ? 'Move the mark' : 'Mark the spot on the picture'}</button>{n.pin && <button type="button" className={s.link} onClick={() => put(ad.roundId, { pin: null })}>Remove the mark</button>}</div></>}
        </article>) })}</div>
      {open && <div className={s.end}>
        <div><p className={s.mu}>{changes ? `You want changes to ${changes} of ${view.ads.length} ads.` : 'Happy with all of them? Approve them together.'}</p>{error && <p className={s.bad} role="alert">{error}</p>}</div>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void send()}>{busy ? 'Sending…' : changes ? `Ask for changes to ${changes} ad${changes === 1 ? '' : 's'}` : view.ads.length === 1 ? 'Approve the ad' : `Approve all ${view.ads.length} ads`}</button>
      </div>}
    </div>
  )
}
