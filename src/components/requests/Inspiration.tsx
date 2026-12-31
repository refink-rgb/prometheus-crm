'use client'
import { useEffect, useState } from 'react'
import { uploadImage } from '@/lib/requests/upload'
import { conceptPlan, type Answers, type Idea } from '@/lib/requests/model'
import Zoom from './Zoom'
import s from './requests.module.css'

interface LibraryAd { id: string; public_url: string; brand?: string; ad_archetype?: string; description?: string }
interface Facet { value: string; count: number }
const PAGE = 24
const pretty = (v: string) => { const t = v.replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1) }

/** Ideas for the ads: from the shared library, or the strategist's own. */
export default function Inspiration({ requestId, a, set }: { requestId: string; a: Answers; set: (p: Partial<Answers>) => void }) {
  const [q, setQ] = useState('')
  const [industry, setIndustry] = useState('')
  const [kind, setKind] = useState('')
  const [facets, setFacets] = useState<{ industry: Facet[]; archetype: Facet[] }>({ industry: [], archetype: [] })
  // `key` says which search these ads answer, so a slow old search never shows under a new one.
  const [found, setFound] = useState<{ key: string; ads: LibraryAd[]; total: number; error: string }>({ key: '', ads: [], total: 0, error: '' })
  const [more, setMore] = useState({ key: '', count: PAGE })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(-1)

  const key = new URLSearchParams({ q, industry, archetype: kind }).toString()
  const limit = more.key === key ? more.count : PAGE
  useEffect(() => {
    fetch('/api/creative/inspiration?facets=1').then(r => (r.ok ? r.json() : null)).then(d => d?.facets && setFacets(d.facets), () => {})
  }, [])
  useEffect(() => {
    const stop = new AbortController()
    const t = setTimeout(() => {
      fetch(`/api/creative/inspiration?${key}&limit=${limit}`, { signal: stop.signal })
        .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setFound({ key, ads: d.ads, total: d.total, error: '' }) })
        .catch(() => { if (!stop.signal.aborted) setFound({ key, ads: [], total: 0, error: 'The library didn’t load. Try again in a moment.' }) })
    }, 300)
    return () => { clearTimeout(t); stop.abort() }
  }, [key, limit])

  const toggle = (ad: LibraryAd) => set({
    picks: a.picks.some(p => p.id === ad.id) ? a.picks.filter(p => p.id !== ad.id)
      : [...a.picks, { id: ad.id, image: ad.public_url, label: [ad.brand && pretty(ad.brand), ad.ad_archetype && pretty(ad.ad_archetype)].filter(Boolean).join(', '), keep: '' }],
  })
  const idea = (i: number, patch: Partial<Idea>) => set({ ideas: a.ideas.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
  const upload = async (i: number, file?: File) => {
    if (!file) return
    setBusy(i); setError('')
    const r = await uploadImage(requestId, file).catch(() => ({ ok: false as const, error: 'That didn’t upload. Try again.' }))
    setBusy(-1)
    if (r.ok) idea(i, { image: r.url }); else setError(r.error)
  }
  const need = a.ads ? conceptPlan(a.ads, a.versions).length : 0
  const have = a.picks.length + a.ideas.length
  return (
    <div className={s.col16}>
      {need > 0 && <p className={s.mu}>You need {need} concept{need === 1 ? '' : 's'} and have picked {have} idea{have === 1 ? '' : 's'}.{have < need ? ' We’ll come up with the rest.' : ''}{have > need ? ` The first ${need} go into the brief.` : ''}</p>}
      {have > 0 && <section className={`card ${s.col16}`}>
        <h3>Your ideas</h3>
        {a.picks.map(p => <div key={p.id} className={s.picked}>
          <Zoom src={p.image} alt={p.label || 'Picked ad'} />
          <label className={s.field}><span>{p.label || 'Ad from the library'}</span><textarea value={p.keep} placeholder="What do you like about it? Optional" onChange={e => set({ picks: a.picks.map(x => (x.id === p.id ? { ...x, keep: e.target.value } : x)) })} /></label>
          <button type="button" className={s.link} onClick={() => set({ picks: a.picks.filter(x => x.id !== p.id) })}>Remove</button>
        </div>)}
        {a.ideas.map((x, i) => <div key={i} className={s.picked}>
          <div className={s.col}>{x.image ? <Zoom src={x.image} alt={`Picture for your idea ${i + 1}`} /> : <div className={s.empty} style={{ aspectRatio: '4 / 5' }}>No picture</div>}
            <label className={s.link} style={{ cursor: 'pointer' }}>{busy === i ? 'Uploading…' : 'Upload'}<input type="file" className={s.file} accept="image/png,image/jpeg,image/webp" disabled={busy >= 0} onChange={e => void upload(i, e.target.files?.[0])} /></label></div>
          <div className={s.col}><label className={s.field}><span>Your own idea {i + 1}</span><textarea value={x.desc} placeholder="Describe the ad you have in mind" onChange={e => idea(i, { desc: e.target.value })} /></label>
            <input aria-label={`Link for your idea ${i + 1}`} value={x.link} placeholder="Link, if you have one" onChange={e => idea(i, { link: e.target.value })} /></div>
          <button type="button" className={s.link} onClick={() => set({ ideas: a.ideas.filter((_, j) => j !== i) })}>Remove</button>
        </div>)}
      </section>}
      {error && <p className={s.bad} role="alert">{error}</p>}
      <div><button type="button" className="btn-secondary" onClick={() => set({ ideas: [...a.ideas, { desc: '', link: '', image: '' }] })}>+ Add my own idea</button></div>
      <section className={s.col16}>
        <h3>Browse the library</h3>
        <div className={s.two} style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <input type="search" aria-label="Search the library" placeholder="Search a brand or an idea" value={q} onChange={e => setQ(e.target.value)} />
          <select aria-label="Industry" value={industry} onChange={e => setIndustry(e.target.value)}><option value="">All industries</option>{facets.industry.map(f => <option key={f.value} value={f.value}>{pretty(f.value)} ({f.count})</option>)}</select>
          <select aria-label="Kind of ad" value={kind} onChange={e => setKind(e.target.value)}><option value="">All kinds of ads</option>{facets.archetype.map(f => <option key={f.value} value={f.value}>{pretty(f.value)} ({f.count})</option>)}</select>
        </div>
        <p role="status" className={`${s.sm} ${found.key === key && found.error ? s.bad : s.mu}`}>{found.key !== key ? 'Searching…' : found.error || (found.total ? `${found.total.toLocaleString('en-US')} ads` : 'Nothing found. Try fewer words.')}</p>
        <div className={s.gal}>{found.ads.map(ad => {
          const on = a.picks.some(p => p.id === ad.id)
          return <div key={ad.id} className={`${s.ga} ${on ? s.gaOn : ''}`}><Zoom src={ad.public_url} alt={[ad.brand, ad.ad_archetype].filter(Boolean).map(v => pretty(v!)).join(', ') || 'Ad'} />
            <div><span className={s.sm}><b>{pretty(ad.brand || 'Unknown brand')}</b>{ad.ad_archetype && <><br /><span className={s.mu}>{pretty(ad.ad_archetype)}</span></>}</span>
              <button type="button" className={on ? 'btn-primary' : 'btn-secondary'} aria-pressed={on} onClick={() => toggle(ad)}>{on ? '✓ Picked' : 'Pick'}</button></div></div>
        })}</div>
        {found.key === key && found.total > found.ads.length && <div><button type="button" className="btn-secondary" onClick={() => setMore({ key, count: limit + PAGE })}>Show more</button></div>}
      </section>
    </div>
  )
}
