'use client'
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import BrandMark from '@/components/BrandMark'
import s from './requests.module.css'

/** The code is spent only when they press the button, so a mail scanner that opens the link can't use it up. */
export default function Welcome() {
  const [password, setPassword] = useState('')
  const [signedIn, setSignedIn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    if (password.length < 10) { setError('Use at least 10 characters.'); return }
    setBusy(true); setError('')
    const auth = createClient().auth
    if (!signedIn) {
      const r = await auth.verifyOtp({ type: 'recovery', token_hash: location.hash.slice(1) })
      if (r.error) { setBusy(false); setError('This link has been used or is too old. Ask us for a new one.'); return }
      setSignedIn(true)
    }
    const r = await auth.updateUser({ password })
    if (r.error) { setBusy(false); setError(r.error.message); return }
    location.href = '/client'
  }
  return (
    <form className={`card ${s.col16}`} style={{ width: '100%', maxWidth: 400 }} onSubmit={e => { e.preventDefault(); void save() }}>
      <div className={s.rowx} style={{ fontWeight: 800 }}><BrandMark size={28} /> Prometheus</div>
      <h1 style={{ fontSize: 22, fontWeight: 700 }}>Choose your password</h1>
      <p className={s.mu}>You’ll use it with your email to see your ads and approve them.</p>
      <label className={s.field}><span>Password <small>At least 10 characters</small></span><input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
      {error && <p className={s.bad} role="alert">{error}</p>}
      <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save and see my ads'}</button>
    </form>
  )
}
