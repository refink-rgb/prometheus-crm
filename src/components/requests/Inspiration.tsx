'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { addCompetitor, keepOwnAd, loadOwnAds, pickForMe, removeCompetitor, suggestAds } from '@/lib/requests/actions'
import { uploadImage } from '@/lib/requests/upload'
import type { OwnAds } from '@/lib/requests/own-ads'
import { conceptPlan, libraryPick, RECENT_DAYS, started, SUGGESTED, type Answers, type Competitor, type Idea, type Pick as Picked, type Source } from '@/lib/requests/model'
import Zoom from './Zoom'
import s from './requests.module.css'

interface LibraryAd { id: string; public_url: string; brand?: string; ad_archetype?: string }
interface Facet { value: string; count: number }
type Tab = Source | 'mine'
const BLANK: Idea = { desc: '', link: '', image: '' }
const PAGE = 24
const PICTURES = 'image/png,image/jpeg,image/webp'
const pretty = (v: string) => { const t = v.replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1) }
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
  const [ideas, setIdeas] = useState<{ ads: Picked[]; error: string }>({ ads: [], error: '' })
  const [finding, setFinding] = useState(false)
  const [picking, setPicking] = useState(false)
  const [note, setNote] = useState('')
  /** Every ad we suggested, and every pick taken out again: neither comes back by itself. */
  const seen = useRef(new Set<string>()), out = useRef(new Set<string>())
  const top = useRef<HTMLHeadingElement>(null)
  const need = a.ads ? conceptPlan(a.ads, a.versions).length : 0
  const mine = a.ideas.filter(started)
  const have = a.picks.length + mine.length
  const full = need > 0 && have >= need

  const open = (t: Tab) => {
    setTab(t); setError('')
    if (t === 'library' && !ideas.ads.length) void more()
    if (t !== 'own' || (own && !('error' in own))) return
    setOwn(null)
    loadOwnAds(brand.id).then(r => setOwn(r.ok ? r : { error: r.error }), () => setOwn({ error: 'The brand’s ads didn’t load. Try again in a moment.' }))
  }
  /** New suggestions take the place of the old ones. The library ads already picked stay, in front. */
  const more = async () => {
    if (finding) return
    setFinding(true); setIdeas(x => ({ ...x, error: '' }))
    const r = await suggestAds(requestId, now(), [...seen.current, ...out.current, ...now().picks.map(p => p.id)]).catch(() => ({ ok: false as const, error: 'The suggestions didn’t load. Check your connection.' }))
    setFinding(false)
    if (!r.ok) { setIdeas(x => ({ ...x, error: r.error })); return }
    r.picks.forEach(p => seen.current.add(p.id))
    const kept = now().picks.filter(p => p.from === 'library')
    setIdeas({ ads: [...kept, ...r.picks.filter(p => !kept.some(k => k.id === p.id))], error: '' })
    if (seen.current.size > r.picks.length) top.current?.scrollIntoView({ block: 'start' })
  }
  const places = () => { const x = now(); return (x.ads ? conceptPlan(x.ads, x.versions).length : 0) - x.picks.length - x.ideas.filter(started).length }
  const fill = async () => {
    setPicking(true); setError(''); setNote('')
    const r = await pickForMe(requestId, now(), places(), [...out.current]).catch(() => ({ ok: false as const, error: 'We couldn’t pick ads. Check your connection.' }))
    setPicking(false)
    if (!r.ok) { setError(r.error); return }
    const have = now().picks
    set({ picks: [...have, ...r.picks.filter(p => !have.some(h => h.id === p.id)).slice(0, Math.max(places(), 0))] })
    setNote(r.note)
  }
  const drop = (id: string) => { setNote(''); out.current.add(id); set({ picks: now().picks.filter(p => p.id !== id) }) }
  const toggle = async (ad: Picked) => {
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
    out.current.delete(ad.id)
    set({ picks: [...now().picks, { ...ad, image, keep: '' }] })
  }
  const gallery = (ads: Picked[]) => <div className={s.gal}>{ads.map(ad => {
    const on = a.picks.some(p => p.id === ad.id)
    return <div key={ad.id} className={`${s.ga} ${on ? s.gaOn : ''}`}><Zoom src={ad.image} alt={ad.label} />
      <div><span className={s.sm}><b>{ad.label}</b>{ad.why && <><br /><span className={s.mu}>{ad.why}</span></>}</span>
        <button type="button" className={on ? 'btn-primary' : 'btn-secondary'} aria-pressed={on} disabled={saving.includes(ad.id) || (full && !on)} onClick={() => void toggle(ad)}>{saving.includes(ad.id) ? 'Saving…' : on ? '✓ Picked' : 'Pick'}</button></div></div>
  })}</div>

  const another = <button type="button" className="btn-secondary" disabled={finding} onClick={() => void more()}>{finding ? 'Finding more…' : `Get another ${SUGGESTED}`}</button>
  const from = (f: Source) => a.picks.filter(p => p.from === f).length
  const doors: [Source, string, string][] = [
    ['own', `${brand.name}’s own ads`, 'What has already worked for this brand.'],
    ['competitor', 'Competitors', 'What similar brands are running.'],
    ['library', 'Inspiration library', 'Good ads from any brand or industry.'],
  ]
  return (
    <div className={s.col16}>
      <section className={s.tray} aria-label="Your ideas so far">
        <div className={s.trayTop}>
          <p role="status"><b>{need ? `${have} of ${plural(need, 'idea')} picked` : `${plural(have, 'idea')} picked`}</b>{' '}
            <span className={s.mu}>{!need ? 'Pick ads you want ours to learn from.' : have > need ? `The first ${need} go into the brief.` : full ? 'One for every concept. To swap one, take it out first.' : 'An idea is a real ad we use as the starting point for one concept. We’ll come up with any you leave empty.'}</span></p>
          {need > 0 && !full && <button type="button" className="btn-primary" disabled={picking} onClick={() => void fill()}>{picking ? 'Picking…' : have ? 'Pick the rest for me' : 'Pick for me'}</button>}
        </div>
        <ol className={s.slots}>{Array.from({ length: Math.max(need, have) }, (_, i) => {
          const p = a.picks[i], idea = mine[i - a.picks.length]
          /* eslint-disable @next/next/no-img-element */
          return <li key={i} className={p || idea ? s.slotOn : ''}>{p ? <button type="button" title={`Take out ${p.label || 'this ad'}`} aria-label={`Take out ${p.label || `idea ${i + 1}`}`} onClick={() => drop(p.id)}><img src={p.image} alt="" /><span aria-hidden>×</span></button>
            : idea?.image ? <img src={idea.image} alt={`Your idea ${i - a.picks.length + 1}`} /> : i + 1}</li>
          /* eslint-enable @next/next/no-img-element */
        })}</ol>
        {note && <p className={s.mu} role="status">{note}</p>}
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
          {gallery(own.ads.map(x => ({ id: x.id, image: x.image, label: x.label, keep: '', why: x.detail, from: 'own' })))}</>}
      </section>}
      {tab === 'competitor' && <Competitors {...{ requestId, brand, competitors, setCompetitors, setError }} full={full} picked={a.picks} gallery={gallery} onPick={p => set({ picks: [...now().picks, p] })} />}
      {tab === 'library' && <section className={s.col16}>
        <div className={s.trayTop}>
          <div><h3 ref={top} className={s.under}>Suggested for this request</h3><p className={s.mu}>Chosen by AI to fit the product, audience, angle and theme. Leaves out ads {brand.name} used in the last {RECENT_DAYS} days.</p></div>
          {ideas.ads.length > 0 && another}
        </div>
        {finding && !ideas.ads.length && <p className={s.mu} role="status">Finding ads that fit. This can take a few seconds…</p>}
        {ideas.error && <p className={s.bad} role="alert">{ideas.error} <button type="button" className={s.link} onClick={() => void more()}>Try again</button></p>}
        {ideas.ads.length > 0 && <>{gallery(ideas.ads)}<div>{another}</div></>}
        <Library gallery={gallery} />
      </section>}
      {tab === 'mine' && <OwnIdeas requestId={requestId} a={a} set={set} now={now} setError={setError} />}

      {a.picks.length > 0 && <section className={`card ${s.col16}`}>
        <h3>What do you like about the ads you picked?</h3>
        {a.picks.map(p => <div key={p.id} className={s.picked}>
          <Zoom src={p.image} alt={p.label || 'Picked ad'} />
          <label className={s.field}><span>{p.label || 'Picked ad'}</span>{p.why && <small>{p.why}</small>}<textarea value={p.keep} placeholder="Optional. It helps us keep the right part." onChange={e => set({ picks: now().picks.map(x => (x.id === p.id ? { ...x, keep: e.target.value } : x)) })} /></label>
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

function Competitors({ requestId, brand, competitors, setCompetitors, setError, full, picked, gallery, onPick }: CompetitorProps) {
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
      {found.ready && gallery(found.ads.map(x => libraryPick(x, 'competitor')))}
      <div className={s.rowx}>
        <a className="btn-secondary" href={`https://www.facebook.com/ads/library/?${new URLSearchParams({ active_status: 'active', ad_type: 'all', country: 'ALL', media_type: 'image', search_type: 'keyword_unordered', q: c.name })}`} target="_blank" rel="noreferrer">See their ads on Meta ↗</a>
        {!full && <label className="btn-secondary" style={{ cursor: 'pointer' }}>{busy === 'upload' ? 'Uploading…' : 'Upload a screenshot of one'}<input type="file" className={s.file} accept={PICTURES} disabled={!!busy} onChange={e => { void upload(e.target.files?.[0], c.name); e.target.value = '' }} /></label>}
        <button type="button" className={s.link} onClick={() => void remove(c.id)}>Remove {c.name}</button>
      </div></>}
  </section>
}
interface CompetitorProps {
  requestId: string; brand: { id: string }; competitors: Competitor[]; setCompetitors: Props['setCompetitors']; setError: (e: string) => void
  full: boolean; picked: Picked[]; gallery: (ads: Picked[]) => ReactNode; onPick: (p: Picked) => void
}

function Library({ gallery }: { gallery: (ads: Picked[]) => ReactNode }) {
  const [q, setQ] = useState('')
  const [industry, setIndustry] = useState('')
  const [kind, setKind] = useState('')
  const [facets, setFacets] = useState<{ industry: Facet[]; archetype: Facet[] }>({ industry: [], archetype: [] })
  const [more, setMore] = useState({ key: '', count: PAGE })
  const key = q.trim() || industry || kind ? new URLSearchParams({ q, industry, archetype: kind }).toString() : ''
  const limit = more.key === key ? more.count : PAGE
  const found = useLibrary(key, limit)
  useEffect(() => {
    fetch('/api/creative/inspiration?facets=1').then(r => (r.ok ? r.json() : null)).then(d => d?.facets && setFacets(d.facets), () => {})
  }, [])
  return <section className={s.col16}>
    <h3>Or search the whole library</h3>
    <div className={s.two} style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
      <input type="search" aria-label="Search the library" placeholder="Search a brand or an idea" value={q} onChange={e => setQ(e.target.value)} />
      <select aria-label="Industry" value={industry} onChange={e => setIndustry(e.target.value)}><option value="">All industries</option>{facets.industry.map(f => <option key={f.value} value={f.value}>{pretty(f.value)} ({f.count})</option>)}</select>
      <select aria-label="Kind of ad" value={kind} onChange={e => setKind(e.target.value)}><option value="">All kinds of ads</option>{facets.archetype.map(f => <option key={f.value} value={f.value}>{pretty(f.value)} ({f.count})</option>)}</select>
    </div>
    {key && <><p role="status" className={found.ready && found.error ? s.bad : s.mu}>{!found.ready ? 'Searching…' : found.error || (found.total ? `${found.total.toLocaleString('en-US')} ads` : 'Nothing found. Try fewer words.')}</p>
    {gallery(found.ads.map(x => libraryPick(x, 'library')))}
    {found.ready && found.total > found.ads.length && <div><button type="button" className="btn-secondary" onClick={() => setMore({ key, count: limit + PAGE })}>Show more</button></div>}</>}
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
