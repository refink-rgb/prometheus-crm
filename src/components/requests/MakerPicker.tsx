'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { setMaker } from '@/lib/requests/actions'

export default function MakerPicker({ requestId, value, people }: { requestId: string; value: string | null; people: { id: string; name: string }[] }) {
  const router = useRouter()
  const [v, setV] = useState(value ?? '')
  const [error, setError] = useState('')
  const pick = async (id: string) => {
    const old = v
    setV(id); setError('')
    const r = await setMaker(requestId, id || null).catch(() => ({ ok: false as const, error: 'Not saved. Try again.' }))
    if (r.ok) router.refresh(); else { setV(old); setError(r.error) }
  }
  return <span><select aria-label="Who makes the ads" style={{ width: 'auto', padding: '6px 10px' }} value={v} onChange={e => void pick(e.target.value)}><option value="">Nobody yet</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>{error && <span role="alert" style={{ color: 'var(--danger)' }}> {error}</span>}</span>
}
