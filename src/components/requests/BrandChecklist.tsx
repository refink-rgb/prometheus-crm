'use client'
import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BRAND_DOC_ACCEPT } from '@/lib/brand-docs'
import { setGapOwner } from '@/lib/requests/actions'
import type { Readiness } from '@/lib/requests/readiness'
import { uploadBrandFile } from '@/lib/requests/upload'
import s from './requests.module.css'

/** What we have for a brand, what is missing and who is getting it. Missing files can be added right here. */
export default function BrandChecklist({ brandId, readiness, canOpenBrand, people }: { brandId: string; readiness: Readiness; canOpenBrand: boolean; people: { id: string; name: string }[] }) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const run = async (what: string, job: () => Promise<{ ok: true } | { ok: false; error: string }>, lost: string) => {
    setBusy(what); setError('')
    const r = await job().catch(() => ({ ok: false as const, error: lost }))
    setBusy('')
    if (r.ok) router.refresh(); else setError(r.error)
  }
  const add = (file: File | undefined) => { if (file) void run(kind, () => uploadBrandFile(brandId, kind, file), 'That didn’t upload. Try again.') }
  return (
    <div>
      {readiness.items.map(i => (
        <div key={i.key} className={s.check}>
          <span className={`${s.mark} ${i.ok ? s.good : i.required ? s.bad : s.mu}`} role="img" aria-label={i.ok ? 'We have it' : 'Missing'}>{i.ok ? '✓' : '✕'}</span>
          <span><b>{i.label}</b>{!i.required && <span className={s.mu}> (nice to have)</span>}<br /><span className={`${s.mu} ${s.sm}`}>{i.note}</span></span>
          {!i.ok && <span className={s.rowx}>
            {i.required && <label className={s.rowx}><span className={s.mu}>Who gets it</span><select style={{ width: 'auto', padding: '5px 8px' }} aria-label={`Who gets the ${i.label}`} disabled={!!busy} value={i.owner} onChange={e => { const v = e.target.value; void run(i.key, () => setGapOwner(brandId, i.key, v), 'Not saved. Try again.') }}>
              <option value="">Nobody yet</option><option value="client">The client</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
            {i.file && <button type="button" className={s.link} disabled={!!busy} onClick={() => { setKind(i.file); requestAnimationFrame(() => input.current?.click()) }}>{busy === i.file ? 'Uploading…' : 'Upload it'}</button>}
            {canOpenBrand && !i.file && <a className={s.link} href={`/brands/${brandId}?tab=${i.tab}`} target="_blank" rel="noreferrer">Fill it in</a>}
          </span>}
        </div>
      ))}
      <input ref={input} type="file" hidden accept={BRAND_DOC_ACCEPT} onChange={e => { add(e.target.files?.[0]); e.target.value = '' }} />
      {error && <p className={s.bad} role="alert">{error}</p>}
    </div>
  )
}
