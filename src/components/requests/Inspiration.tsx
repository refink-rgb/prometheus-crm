'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { addCompetitor, keepOwnAd, loadOwnAds, removeCompetitor } from '@/lib/requests/actions'
import { uploadImage } from '@/lib/requests/upload'
import type { OwnAds } from '@/lib/requests/own-ads'
import { conceptPlan, started, type Answers, type Competitor, type Idea, type Pick as Picked, type Source } from '@/lib/requests/model'
import Zoom from './Zoom'
import s from './requests.module.css'

interface LibraryAd { id: string; public_url: string; brand?: string; ad_archetype?: string }
interface Facet { value: string; count: number }
interface Shown { id: string; image: string; title: string; detail: string }
type Tab = Source | 'mine'
const BLANK: Idea = { desc: '', link: '', image: '' }
const PAGE = 24
const PICTURES = 'image/png,image/jpeg,image/webp'
const pretty = (v: string) => { const t = v.replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1) }
const toShown = (ad: LibraryAd): Shown => ({ id: ad.id, image: ad.public_url, title: pretty(ad.brand || 'Unknown brand'), detail: ad.ad_archetype ? pretty(ad.ad_archetype) : '' })
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

interface Props {
  requestId: string; brand: { id: string; name: string }; competitors: Competitor[]; setCompetitors: (change: (c: Competitor[]) => Competitor[]) => void
  a: Answers; set: (p: Partial<Answers>) => void; now: () => Answers
}

/** Ideas for the ads. First choose where to look, then pick. One idea per concept is plenty. */
export default function Inspiration({ requestId, brand, competitors, setCompetitors, a, set, now }: Props) {
  const [tab, setTab] = useState<Tab | null>(a.ideas.some(i => started(i) && !i.desc.trim()) ? 'mine' : null)
  const [own, setOwn] = useState<OwnAds | { error: string } | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState<string[]>([])
  const need = a.ads ? conceptPlan(a.ads, a.versions).length : 0
  const mine = a.ideas.filter(started)
  const have = a.picks.length + mine.length
  const pictures = [...a.picks.map(p => ({ image: p.image, label: p.label })), ...mine.map((x, i) => ({ image: x.image, label: `Your idea ${i + 1}` }))]

  const open = (t: Tab) => {
    setTab(t); setError('')
    if (t !== 'own' || (own && !('error' in own))) return
    setOwn(null)
    loadOwnAds(brand.id).then(r => setOwn(r.ok ? r : { error: r.error }), () => setOwn({ error: 'The brand’s ads didn’t load. Try again in a moment.' }))
  }
  const drop = (id: string) => set({ picks: now().picks.filter(p => p.id !== id) })
  const toggle = async (ad: Shown, from: Source) => {
    setError('')
    if (now().picks.some(p => p.id === ad.id)) return drop(ad.id)
    if (saving.includes(ad.id)) return
    let image = ad.image
    if (ad.id.startsWith('meta-')) {
      setSaving(x => [...x, ad.id])
      const r = await keepOwnAd(requestId, ad.id.slice(5)).catch(() => ({ ok: false as const, error: 'That ad wasn’t saved. Check your connection.' }))
      setSaving(x => x.filter(i => i !== ad.id))
      if (!r.ok) { setError(r.error); return }
      image = r.url
    }
    const pick: Picked = { id: ad.id, image, label: [ad.title, from !== 'own' && ad.detail].filter(Boolean).join(', '), keep: '', from }
    set({ picks: [...now().picks, pick] })
  }
  const gallery = (ads: Shown[], from: Source) => <div className={s.gal}>{ads.map(ad => {
    const on = a.picks.some(p => p.id === ad.id)
    return <div key={ad.id} className={`${s.ga} ${on ? s.gaOn : ''}`}><Zoom src={ad.image} alt={[ad.title, ad.detail].filter(Boolean).join(', ')} />
      <div><span className={s.sm}><b>{ad.title}</b>{ad.detail && <><br /><span className={s.mu}>{ad.detail}</span></>}</span>
        <button type="button" className={on ? 'btn-primary' : 'btn-secondary'} aria-pressed={on} disabled={saving.includes(ad.id)} onClick={() => void toggle(ad, from)}>{saving.includes(ad.id) ? 'Saving…' : on ? '✓ Picked' : 'Pick'}</button></div></div>
  })}</div>

  const from = (f: Source) => a.picks.filter(p => p.from === f).length
  const doors: [Source, string, string][] = [
    ['own', `${brand.name}’s own ads`, 'What has already worked for this brand.'],
    ['competitor', 'Competitors', 'What similar brands are running.'],
    ['library', 'Inspiration library', 'Good ads from any brand or industry.'],
  ]
  return (
    <div className={s.col16}>
      <section className={s.tray} aria-label="Your ideas so far">
        <p role="status"><b>{need ? `${have} of ${plural(need, 'idea')} picked` : `${plural(have, 'idea')} picked`}</b>{' '}
          <span className={s.mu}>{!need ? 'Pick ads you want ours to learn from.' : have < need ? 'One per concept. We’ll come up with any you leave empty.' : have > need ? `The first ${need} go into the brief.` : 'One for every concept.'}</span></p>
        <ol className={s.slots}>{Array.from({ length: Math.max(need, have) }, (_, i) => { const p = pictures[i]; return <li key={i} className={p ? s.slotOn : ''}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {p?.image ? <img src={p.image} alt={p.label || `Idea ${i + 1}`} /> : i + 1}</li> })}</ol>
      </section>

      <h3>Where do you want to look?</h3>
      <div className={s.doors}>{doors.map(([id, title, what]) => <button key={id} type="button" className={s.door} aria-pressed={tab === id} onClick={() => open(id)}>
        <b>{title}</b><span className={s.mu}>{what}</span>{from(id) > 0 && <span className={s.accent}>{from(id)} picked</span>}</button>)}</div>
      <div><button type="button" className={s.link} aria-pressed={tab === 'mine'} onClick={() => { open('mine'); if (!a.ideas.length) set({ ideas: [BLANK] }) }}>Or describe your own idea{mine.length ? ` (${mine.length})` : ''}</button></div>
      {error && <p className={s.bad} role="alert">{error}</p>}

      {tab === 'own' && <section className={s.col16}>
        <h3>{brand.name}’s own ads</h3>
        {!own ? <p className={s.mu} role="status">Loading the ads…</p> : 'error' in own ? <p className={s.bad} role="alert">{own.error} <button type="button" className={s.link} onClick={() => open('own')}>Try again</button></p> : <>
          <p className={s.mu}>{own.by === 'spend' ? 'Image ads with the most spend in the last 90 days, highest first.' : own.ads.length ? `${own.note} These are the newest images the client approved.` : `${own.note} There are no approved images in Prometheus either.`}</p>
          {gallery(own.ads.map(x => ({ id: x.id, image: x.image, title: x.label, detail: x.detail })), 'own')}</>}
      </section>}
      {tab === 'competitor' && <Competitors {...{ requestId, brand, competitors, setCompetitors, setError }} picked={a.picks} gallery={ads => gallery(ads, 'competitor')} onPick={p => set({ picks: [...now().picks, p] })} />}
      {tab === 'library' && <Library gallery={ads => gallery(ads, 'library')} />}
      {tab === 'mine' && <OwnIdeas requestId={requestId} a={a} set={set} now={now} setError={setError} />}

      {a.picks.length > 0 && <section className={`card ${s.col16}`}>
        <h3>What do you like about the ads you picked?</h3>
        {a.picks.map(p => <div key={p.id} className={s.picked}>
          <Zoom src={p.image} alt={p.label || 'Picked ad'} />
          <label className={s.field}><span>{p.label || 'Picked ad'}</span><textarea value={p.keep} placeholder="Optional. It helps us keep the right part." onChange={e => set({ picks: now().picks.map(x => (x.id === p.id ? { ...x, keep: e.target.value } : x)) })} /></label>
          <button type="button" className={s.link} onClick={() => drop(p.id)}>Remove</button>
        </div>)}
      </section>}
    </div>
  )
}

/** `key` says which search the ads answer, so a slow old search never shows under a new one. */
function useLibrary(key: string, limit: number) {
  const [found, setFound] = useState<{ key: string; ads: LibraryAd[]; total: number; error: string }>({ key: '', ads: [], total: 0, error: '' })
  useEffect(() => {
    if (!key) return
    const stop = new AbortController()
    const t = setTimeout(() => {
      fetch(`/api/creative/inspiration?${key}&limit=${limit}`, { signal: stop.signal })
        .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); setFound({ key, ads: d.ads, total: d.total, error: '' }) })
        .catch(() => { if (!stop.signal.aborted) setFound({ key, ads: [], total: 0, error: 'The ads didn’t load. Try again in a moment.' }) })
    }, 300)
    return () => { clearTimeout(t); stop.abort() }
  }, [key, limit])
  return { ...found, ready: found.key === key }
}

function Competitors({ requestId, brand, competitors, setCompetitors, setError, picked, gallery, onPick }: CompetitorProps) {
  const [chosen, setChosen] = useState(competitors[0]?.id ?? '')
  const [adding, setAdding] = useState(!competitors.length)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState('')
  const c = competitors.find(x => x.id === chosen) ?? competitors[0]
  const found = useLibrary(c ? new URLSearchParams({ brand: c.name }).toString() : '', 60)
  const add = async () => {
    setBusy('add'); setError('')
    const r = await addCompetitor(brand.id, name).catch(() => ({ ok: false as const, error: 'Not added. Check your connection.' }))
    setBusy('')
    if (!r.ok) { setError(r.error); return }
    setCompetitors(x => [...x, r.competitor]); setChosen(r.competitor.id); setName(''); setAdding(false)
  }
  const remove = async (id: string) => {
    setError('')
    const r = await removeCompetitor(id).catch(() => ({ ok: false as const, error: 'Not removed. Check your connection.' }))
    if (r.ok) { setCompetitors(x => x.filter(i => i.id !== id)); if (competitors.length === 1) setAdding(true) } else setError(r.error)
  }
  const upload = async (file: File | undefined, who: string) => {
    if (!file) return
    setBusy('upload'); setError('')
    const r = await uploadImage(requestId, file).catch(() => ({ ok: false as const, error: 'That didn’t upload. Try again.' }))
    setBusy('')
    if (r.ok) onPick({ id: `upload-${r.path.split('/').pop()}`, image: r.url, label: who, keep: '', from: 'competitor' }); else setError(r.error)
  }
  const uploads = c ? picked.filter(p => p.id.startsWith('upload-') && p.label === c.name).length : 0
  return <section className={s.col16}>
    <h3>Competitors</h3>
    <div className={s.optsRow}>
      {competitors.map(x => <button key={x.id} type="button" className={s.step} aria-current={x.id === c?.id ? 'true' : undefined} onClick={() => setChosen(x.id)}>{x.name}</button>)}
      {!adding && <button type="button" className={s.link} onClick={() => setAdding(true)}>+ Add a competitor</button>}
    </div>
    {adding && <form className={s.rowx} onSubmit={e => { e.preventDefault(); void add() }}>
      <input aria-label="Competitor’s name" placeholder="Name of the brand" value={name} maxLength={120} style={{ maxWidth: 320 }} onChange={e => setName(e.target.value)} />
      <button type="submit" className="btn-primary" disabled={!name.trim() || busy === 'add'}>{busy === 'add' ? 'Adding…' : 'Add'}</button>
      {competitors.length > 0 && <button type="button" className={s.link} onClick={() => { setAdding(false); setName('') }}>Cancel</button>}
    </form>}
    {!c ? <p className={s.mu}>Add the first competitor. They stay on the brand, so the next request has them too.</p> : <>
      <p role="status" className={found.ready && found.error ? s.bad : s.mu}>{!found.ready ? 'Loading the ads…' : found.error || (found.total ? `${plural(found.total, 'ad')} from ${c.name} in our library.` : `We have no ads from ${c.name} in our library yet.`)}{uploads > 0 && ` You added ${uploads}.`}</p>
      {found.ready && gallery(found.ads.map(toShown))}
      <div className={s.rowx}>
        <a className="btn-secondary" href={`https://www.facebook.com/ads/library/?${new URLSearchParams({ active_status: 'active', ad_type: 'all', country: 'ALL', media_type: 'image', search_type: 'keyword_unordered', q: c.name })}`} target="_blank" rel="noreferrer">See their ads on Meta ↗</a>
        <label className="btn-secondary" style={{ cursor: 'pointer' }}>{busy === 'upload' ? 'Uploading…' : 'Upload a screenshot of one'}<input type="file" className={s.file} accept={PICTURES} disabled={!!busy} onChange={e => { void upload(e.target.files?.[0], c.name); e.target.value = '' }} /></label>
        <button type="button" className={s.link} onClick={() => void remove(c.id)}>Remove {c.name}</button>
      </div></>}
  </section>
}
interface CompetitorProps {
  requestId: string; brand: { id: string }; competitors: Competitor[]; setCompetitors: Props['setCompetitors']; setError: (e: string) => void
  picked: Picked[]; gallery: (ads: Shown[]) => ReactNode; onPick: (p: Picked) => void
}

function Library({ gallery }: { gallery: (ads: Shown[]) => ReactNode }) {
  const [q, setQ] = useState('')
  const [industry, setIndustry] = useState('')
  const [kind, setKind] = useState('')
  const [facets, setFacets] = useState<{ industry: Facet[]; archetype: Facet[] }>({ industry: [], archetype: [] })
  const [more, setMore] = useState({ key: '', count: PAGE })
  const key = new URLSearchParams({ q, industry, archetype: kind }).toString()
  const limit = more.key === key ? more.count : PAGE
  const found = useLibrary(key, limit)
  useEffect(() => {
    fetch('/api/creative/inspiration?facets=1').then(r => (r.ok ? r.json() : null)).then(d => d?.facets && setFacets(d.facets), () => {})
  }, [])
  return <section className={s.col16}>
    <h3>Inspiration library</h3>
    <div className={s.two} style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
      <input type="search" aria-label="Search the library" placeholder="Search a brand or an idea" value={q} onChange={e => setQ(e.target.value)} />
      <select aria-label="Industry" value={industry} onChange={e => setIndustry(e.target.value)}><option value="">All industries</option>{facets.industry.map(f => <option key={f.value} value={f.value}>{pretty(f.value)} ({f.count})</option>)}</select>
      <select aria-label="Kind of ad" value={kind} onChange={e => setKind(e.target.value)}><option value="">All kinds of ads</option>{facets.archetype.map(f => <option key={f.value} value={f.value}>{pretty(f.value)} ({f.count})</option>)}</select>
    </div>
    <p role="status" className={found.ready && found.error ? s.bad : s.mu}>{!found.ready ? 'Searching…' : found.error || (found.total ? `${found.total.toLocaleString('en-US')} ads` : 'Nothing found. Try fewer words.')}</p>
    {gallery(found.ads.map(toShown))}
    {found.ready && found.total > found.ads.length && <div><button type="button" className="btn-secondary" onClick={() => setMore({ key, count: limit + PAGE })}>Show more</button></div>}
  </section>
}

function OwnIdeas({ requestId, a, set, now, setError }: Pick<Props, 'requestId' | 'a' | 'set' | 'now'> & { setError: (e: string) => void }) {
  const [busy, setBusy] = useState(-1)
  const idea = (i: number, patch: Partial<Idea>) => set({ ideas: now().ideas.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
  const upload = async (i: number, file?: File) => {
    if (!file) return
    setBusy(i); setError('')
    const r = await uploadImage(requestId, file).catch(() => ({ ok: false as const, error: 'That didn’t upload. Try again.' }))
    setBusy(-1)
    if (r.ok) idea(i, { image: r.url }); else setError(r.error)
  }
  return <section className={s.col16}>
    <h3>Your own ideas</h3>
    {a.ideas.map((x, i) => <div key={i} className={s.picked}>
      <div className={s.col}>{x.image ? <Zoom src={x.image} alt={`Picture for your idea ${i + 1}`} /> : <div className={s.empty} style={{ aspectRatio: '4 / 5' }}>No picture</div>}
        <label className={s.link} style={{ cursor: 'pointer' }}>{busy === i ? 'Uploading…' : 'Upload'}<input type="file" className={s.file} accept={PICTURES} disabled={busy >= 0} onChange={e => void upload(i, e.target.files?.[0])} /></label></div>
      <div className={s.col}><label className={s.field}><span>Your own idea {i + 1}</span><textarea value={x.desc} placeholder="Describe the ad you have in mind" onChange={e => idea(i, { desc: e.target.value })} /></label>
        <input aria-label={`Link for your idea ${i + 1}`} value={x.link} placeholder="Link, if you have one" onChange={e => idea(i, { link: e.target.value })} /></div>
      <button type="button" className={s.link} onClick={() => set({ ideas: now().ideas.filter((_, j) => j !== i) })}>Remove</button>
    </div>)}
    <div><button type="button" className="btn-secondary" onClick={() => set({ ideas: [...now().ideas, BLANK] })}>+ Add {a.ideas.length ? 'another' : 'an'} idea</button></div>
  </section>
}
