'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createRequest } from '@/lib/requests/actions'
import s from './requests.module.css'

export default function NewRequest({ brands }: { brands: { id: string; name: string; ready: boolean }[] }) {
  const router = useRouter()
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const start = async () => {
    setBusy(true); setError('')
    const r = await createRequest(id).catch(() => ({ ok: false as const, error: 'Could not start the request. Try again.' }))
    if (r.ok) router.push(`/requests/${r.id}`); else { setBusy(false); setError(r.error) }
  }
  return (
    <div className={s.rowx}>
      <select aria-label="Brand" style={{ width: 'auto', minWidth: 230 }} value={id} onChange={e => setId(e.target.value)}>
        <option value="">Choose a brand</option>
        <optgroup label="Ready">{brands.filter(b => b.ready).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</optgroup>
        <optgroup label="Something is missing">{brands.filter(b => !b.ready).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</optgroup>
      </select>
      <button type="button" className="btn-primary" disabled={!id || busy} onClick={() => void start()}>{busy ? 'Starting…' : 'New request'}</button>
      {error && <span className={s.bad} role="alert">{error}</span>}
    </div>
  )
}
