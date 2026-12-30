'use client'
import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BRAND_DOC_ACCEPT } from '@/lib/brand-docs'
import type { Readiness } from '@/lib/requests/readiness'
import { uploadBrandFile } from '@/lib/requests/upload'
import s from './requests.module.css'

/** What we have for a brand and what is missing. Missing files can be added right here. */
export default function BrandChecklist({ brandId, readiness, canOpenBrand }: { brandId: string; readiness: Readiness; canOpenBrand: boolean }) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const add = async (file: File | undefined) => {
    if (!file) return
    setBusy(kind); setError('')
    const r = await uploadBrandFile(brandId, kind, file).catch(() => ({ ok: false as const, error: 'That didn’t upload. Try again.' }))
    setBusy('')
    if (r.ok) router.refresh()
    else setError(r.error)
  }
  return (
    <div>
      {readiness.items.map(i => (
        <div key={i.key} className={s.check}>
          <span className={`${s.mark} ${i.ok ? s.good : i.required ? s.bad : s.mu}`} role="img" aria-label={i.ok ? 'We have it' : 'Missing'}>{i.ok ? '✓' : '✕'}</span>
          <span><b>{i.label}</b>{!i.required && <span className={s.mu}> (nice to have)</span>}<br /><span className={`${s.mu} ${s.sm}`}>{i.note}</span></span>
          {!i.ok && <span className={s.rowx}>
            {i.file && <button type="button" className={s.link} disabled={!!busy} onClick={() => { setKind(i.file); requestAnimationFrame(() => input.current?.click()) }}>{busy === i.file ? 'Uploading…' : 'Upload it'}</button>}
            {canOpenBrand && !i.file && <a className={s.link} href={`/brands/${brandId}?tab=${i.tab}`} target="_blank" rel="noreferrer">Fill it in</a>}
            {!canOpenBrand && !i.file && i.required && <span className={`${s.mu} ${s.sm}`}>Ask the team to fill it in</span>}
          </span>}
        </div>
      ))}
      <input ref={input} type="file" hidden accept={BRAND_DOC_ACCEPT} onChange={e => { void add(e.target.files?.[0]); e.target.value = '' }} />
      {error && <p className={s.bad} role="alert">{error}</p>}
    </div>
  )
}
