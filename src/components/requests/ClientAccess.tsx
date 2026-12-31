'use client'
import { useState } from 'react'
import { useConfirm } from '@/components/ConfirmDialog'
import { inviteClient, removeClient } from '@/lib/requests/client-access-actions'
import s from './requests.module.css'

export interface ClientPerson { id: string; name: string; email: string }

/** Who can sign in for a brand and see its ads. */
export default function ClientAccess({ brandId, brand, people }: { brandId: string; brand: string; people: ClientPerson[] }) {
  const confirm = useConfirm()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [link, setLink] = useState<{ email: string; url: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState('')
  const [error, setError] = useState('')
  const invite = async (n: string, e: string) => {
    setBusy(true); setError(''); setState(''); setLink(null)
    const r = await inviteClient(brandId, n, e).catch(() => ({ ok: false as const, error: 'Not saved. Try again.' }))
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    setLink({ email: e.trim(), url: new URL(r.path, location.href).href }); setAdding(false); setName(''); setEmail('')
  }
  const remove = async (p: ClientPerson) => {
    if (!(await confirm({ title: `Remove ${p.name}?`, message: `They can no longer sign in to see ${brand}’s ads.`, confirmLabel: 'Remove', danger: true }))) return
    const r = await removeClient(brandId, p.id).catch(() => ({ ok: false as const, error: 'Not removed. Try again.' }))
    if (!r.ok) setError(r.error)
  }
  return (
    <section className={s.col}>
      <h4>Who can sign in for {brand}</h4>
      {people.length ? people.map(p => <div key={p.id} className={s.spread}><span><b>{p.name}</b> <span className={s.mu}>{p.email}</span></span><span className={s.rowx}><button type="button" className={s.link} disabled={busy} onClick={() => void invite(p.name, p.email)}>New link</button><button type="button" className={s.link} onClick={() => void remove(p)}>Remove</button></span></div>)
        : <p className={s.mu}>Nobody yet. Add the client, so they can follow the progress and approve their ads.</p>}
      {link && <div className={s.box} role="status"><p><b>Send this link to {link.email}.</b> It works once, for a short time, and lets them choose a password.</p><p style={{ overflowWrap: 'anywhere' }}>{link.url}</p><button type="button" className={s.link} onClick={() => navigator.clipboard.writeText(link.url).then(() => setState('Copied'), () => setState('Couldn’t copy. Select the link instead.'))}>Copy the link</button> {state}</div>}
      {adding ? <form className={s.rowx} onSubmit={e => { e.preventDefault(); void invite(name, email) }}>
        <input aria-label="Client’s name" placeholder="Name" style={{ width: 'auto', flex: '1 1 150px' }} value={name} onChange={e => setName(e.target.value)} />
        <input aria-label="Client’s email" type="email" placeholder="Email" style={{ width: 'auto', flex: '1 1 200px' }} value={email} onChange={e => setEmail(e.target.value)} />
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button><button type="button" className="btn-secondary" onClick={() => setAdding(false)}>Cancel</button>
      </form> : <div><button type="button" className="btn-secondary" onClick={() => setAdding(true)}>+ Add someone from the client</button></div>}
      {error && <p className={s.bad} role="alert">{error}</p>}
    </section>
  )
}
