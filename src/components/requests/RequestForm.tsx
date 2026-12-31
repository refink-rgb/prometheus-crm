'use client'
// The request form. Answers save as the strategist goes; audiences, tones, angles
// and products save on the brand, so the next request starts with them filled in.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useConfirm } from '@/components/ConfirmDialog'
import { addBrandOption, addProduct, deleteDraft, loadStoreProducts, saveDraft, saveProduct, sendRequest } from '@/lib/requests/actions'
import { uploadImage } from '@/lib/requests/upload'
import type { StoreProduct } from '@/lib/requests/store'
import type { Readiness } from '@/lib/requests/readiness'
import {
  conceptPlan, describeAds, describeIdeas, inSentence, inStore, leadsTo, MAX_ADS, money, OPTION_WORDS, PAGE_TYPES, pageLabel, requestMissing, safeUrl, SIZES, STEPS, totalAds, VERSIONS, words,
  type Answers, type BrandOption, type Competitor, type Gap, type OptionKind, type Product,
} from '@/lib/requests/model'
import BrandChecklist from './BrandChecklist'
import Inspiration from './Inspiration'
import Zoom from './Zoom'
import s from './requests.module.css'

/** A number box while someone types: empty, or a whole number from 1. */
const whole = (v: string) => (Number.isInteger(Number(v)) && Number(v) >= 1 ? Number(v) : null)

const homePage = (site: string) => (site.trim() ? safeUrl(/^https?:\/\//i.test(site.trim()) ? site : `https://${site.trim()}`) : '')

type Set = (patch: Partial<Answers>) => void

export default function RequestForm({ requestId, brand, initial, initialTitle, readiness, gaps, options: savedOptions, products: savedProducts, competitors: savedCompetitors, canOpenBrand, people }: {
  requestId: string; brand: { id: string; name: string; website: string }; initial: Answers; initialTitle: string
  readiness: Readiness; gaps: Gap[]; options: BrandOption[]; products: Product[]; competitors: Competitor[]; canOpenBrand: boolean; people: { id: string; name: string }[]
}) {
  const router = useRouter()
  const confirm = useConfirm()
  const [a, setA] = useState(initial)
  const [title, setTitle] = useState(initialTitle)
  const [options, setOptions] = useState(savedOptions)
  const [products, setProducts] = useState(savedProducts)
  const [competitors, setCompetitors] = useState(savedCompetitors)
  const [step, setStep] = useState(0)
  const [state, setState] = useState<{ text: string; bad?: boolean }>({ text: 'Answers save as you go' })
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const chosen = a.productIds.map(id => products.find(p => p.id === id)).filter((p): p is Product => !!p)
  const concepts = a.ads && conceptPlan(a.ads, a.versions).length
  const top = useRef<HTMLHeadingElement>(null)

  // One save at a time, always of the newest answers. Two in flight could land out of order.
  const latest = useRef({ a, title })
  const dirty = useRef(false)
  const running = useRef<Promise<boolean> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flush = async (): Promise<boolean> => {
    clearTimeout(timer.current)
    if (running.current) await running.current
    if (!dirty.current) return true
    dirty.current = false
    setState({ text: 'Saving…' })
    running.current = saveDraft(requestId, latest.current.title, latest.current.a).then(
      r => { if (r.ok) { if (!dirty.current && !pendingProducts.current.size) setState({ text: 'All answers saved' }); return true } dirty.current = true; setState({ text: r.error, bad: true }); return false },
      () => { dirty.current = true; setState({ text: 'Not saved. Check your connection.', bad: true }); return false },
    )
    const ok = await running.current
    running.current = null
    return ok
  }
  const queue = () => { dirty.current = true; setState({ text: 'Saving…' }); clearTimeout(timer.current); timer.current = setTimeout(() => void flush(), 700) }
  const set: Set = patch => { const next = { ...latest.current.a, ...patch }; latest.current.a = next; setA(next); setError(''); queue() }
  const setName = (v: string) => { latest.current.title = v; setTitle(v); queue() }

  // The store is read when the form opens, so prices are today's on every step.
  const [store, setStore] = useState<StoreProduct[] | null>(null)
  const [storeNote, setStoreNote] = useState('Reading the brand’s store…')
  const blocked = gaps.length > 0
  useEffect(() => {
    if (blocked) return
    let live = true
    loadStoreProducts(brand.id).then(r => {
      if (!live) return
      if (!r.ok) { setStoreNote(r.error); return }
      setStore(r.products); setStoreNote('')
      setProducts(ps => ps.map(p => ({ ...p, price: inStore(p, r.products)?.price ?? p.price })))
      for (const [id, p] of pendingProducts.current) pendingProducts.current.set(id, { ...p, price: inStore(p, r.products)?.price ?? p.price })
    }, () => live && setStoreNote('We couldn’t read this brand’s store. Add products by hand, and check that prices are still right.'))
    return () => { live = false }
  }, [brand.id, blocked])

  // Products save on their own row, a moment after the last keystroke.
  const productTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const pendingProducts = useRef(new Map<string, Product>())

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current || running.current || pendingProducts.current.size) e.preventDefault() }
    addEventListener('beforeunload', warn)
    const products = pendingProducts.current
    const newest = latest
    return () => {
      // Leaving inside the app: send whatever the timers hadn't got to.
      removeEventListener('beforeunload', warn)
      clearTimeout(timer.current)
      if (dirty.current) void saveDraft(requestId, newest.current.title, newest.current.a)
      for (const [id, p] of products) void saveProduct(id, { photos: p.photos, points: p.points, price: p.price, url: p.url })
    }
  }, [requestId])

  const missing = useMemo(() => requestMissing(a, { gaps, options, products }), [a, gaps, options, products])
  const go = (n: number) => { setStep(n); void flush(); requestAnimationFrame(() => { top.current?.focus(); window.scrollTo({ top: 0 }) }) }

  const saveProductNow = async (id: string) => {
    clearTimeout(productTimers.current.get(id))
    const p = pendingProducts.current.get(id)
    if (!p) return true
    pendingProducts.current.delete(id)
    const r = await saveProduct(id, { photos: p.photos, points: p.points, price: p.price, url: p.url }).catch(() => ({ ok: false as const, error: 'Product not saved. Check your connection.' }))
    if (!r.ok) { if (!pendingProducts.current.has(id)) pendingProducts.current.set(id, p); setState({ text: r.error, bad: true }); return false }
    if (!dirty.current && !running.current && !pendingProducts.current.size) setState({ text: 'All answers saved' })
    return true
  }
  const changeProduct = (id: string, change: (p: Product) => Product) => {
    const now = pendingProducts.current.get(id) ?? products.find(p => p.id === id)
    if (!now) return
    const next = change(now)
    pendingProducts.current.set(id, next)
    setState({ text: 'Saving…' })
    clearTimeout(productTimers.current.get(id))
    productTimers.current.set(id, setTimeout(() => void saveProductNow(id), 700))
    setProducts(ps => ps.map(p => (p.id === id ? next : p)))
  }

  const send = async () => {
    if (missing.length) { setError(`${missing.length === 1 ? '1 thing is' : `${missing.length} things are`} still missing.`); return }
    setSending(true); setError('')
    const saved = (await Promise.all([flush(), ...[...pendingProducts.current.keys()].map(saveProductNow)])).every(Boolean)
    const r = saved ? await sendRequest(requestId).catch(() => null) : null
    if (r?.ok) { router.refresh(); return }
    setSending(false)
    setError(r?.error ?? 'It didn’t send. Your answers are still here. Try again.')
  }
  const remove = async () => {
    if (!(await confirm({ title: 'Delete this draft?', message: 'Your answers for this request are removed. Audiences, tones, angles and products stay on the brand.', confirmLabel: 'Delete draft', danger: true }))) return
    const r = await deleteDraft(requestId)
    if (r.ok) { dirty.current = false; router.push('/requests') } else setError(r.error)
  }

  const audience = options.find(o => o.id === a.audienceId), tone = options.find(o => o.id === a.toneId), angle = options.find(o => o.id === a.angleId)
  return (
    <>
      <nav aria-label="Form steps">
        <ol className={s.steps}>
          {STEPS.map((label, i) => {
            const done = i < 6 && !missing.some(m => m.step === i)
            return <li key={label}><button type="button" className={s.step} disabled={i > 0 && gaps.length > 0} aria-current={step === i ? 'step' : undefined} onClick={() => go(i)}>{done ? <span className={s.good} aria-label="Done">✓</span> : <span className={s.mu}>{i + 1}</span>}{label}</button></li>
          })}
        </ol>
      </nav>
      <p role="status" className={`${s.sm} ${state.bad ? s.bad : s.mu}`}>{state.text}</p>
      <h2 ref={top} tabIndex={-1} style={{ outline: 'none' }}>{STEPS[step]}</h2>

      {step === 0 && <div className={s.col16}>
        <label className={s.field}><span>Name this request <small>Optional</small></span><input value={title} maxLength={200} onChange={e => setName(e.target.value)} placeholder="New Year gifts" /></label>
        <section className="card"><h3>What we have for {brand.name}</h3><BrandChecklist brandId={brand.id} readiness={readiness} canOpenBrand={canOpenBrand} people={people} /></section>
        {gaps.length > 0 && <section className={`${s.box} ${s.boxBad}`} role="status">
          <h3>We can’t start yet</h3>
          <p>{brand.name} still needs its {new Intl.ListFormat('en').format(gaps.map(g => inSentence(g.label)))}. Add {gaps.length === 1 ? 'it' : 'them'} above, or choose who gets {gaps.length === 1 ? 'it' : 'them'}. The rest of the form opens once everything is in, and this draft is saved.</p>
        </section>}
      </div>}

      {step === 1 && <div className={s.col16}>
        <OptionPicker kind="audience" title="Who are the ads talking to?" brandId={brand.id} options={options} value={a.audienceId} onPick={id => set({ audienceId: id })} onAdded={o => setOptions(x => [...x, o])} />
        <OptionPicker kind="tone" title="How should the ads sound?" brandId={brand.id} options={options} value={a.toneId} onPick={id => set({ toneId: id })} onAdded={o => setOptions(x => [...x, o])} />
        <OptionPicker kind="angle" title="What’s the angle?" hint="The one idea every ad should land." brandId={brand.id} options={options} value={a.angleId} onPick={id => set({ angleId: id })} onAdded={o => setOptions(x => [...x, o])} />
      </div>}

      {step === 2 && <Products requestId={requestId} brandId={brand.id} store={store} note={storeNote} products={products} chosen={a.productIds}
        onAdd={p => { setProducts(ps => (ps.some(x => x.id === p.id) ? ps : [...ps, p])); if (!latest.current.a.productIds.includes(p.id)) set({ productIds: [...latest.current.a.productIds, p.id] }) }}
        onRemove={id => set({ productIds: a.productIds.filter(x => x !== id) })} onChange={changeProduct} />}

      {step === 3 && <div className={s.col16}>
        <div className={s.trio}>
          <label className={s.field}><span>Concepts</span><input type="number" min={1} max={Math.floor(MAX_ADS / a.versions)} step={1} value={concepts ?? ''} onChange={e => { const n = whole(e.target.value); set({ ads: n && totalAds(n, a.versions) }) }} /></label>
          <label className={s.field}><span>Versions per concept</span><select value={a.versions} onChange={e => { const versions = Number(e.target.value); set({ versions, ads: concepts && totalAds(concepts, versions) }) }}>{VERSIONS.map((_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
          <label className={s.field}><span>Total ads</span><input type="number" min={1} max={MAX_ADS} step={1} value={a.ads ?? ''} onChange={e => { const n = whole(e.target.value); set({ ads: n && Math.min(n, MAX_ADS) }) }}
            onBlur={() => { if (concepts && a.ads !== totalAds(concepts, a.versions)) set({ ads: totalAds(concepts, a.versions) }) }} /></label>
        </div>
        {a.ads && <p className={s.mu}>{describeAds(a.ads, a.versions, a.sizes.length)}</p>}
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend style={{ fontWeight: 600, marginBottom: 6 }}>Which sizes?</legend>
          <div className={s.optsRow}>{SIZES.map(z => <label key={z.id} className={s.opt}><input type="checkbox" checked={a.sizes.includes(z.id)} onChange={e => set({ sizes: SIZES.map(x => x.id).filter(x => (x === z.id ? e.target.checked : a.sizes.includes(x))) })} />{z.label}</label>)}</div>
        </fieldset>
        <div className={s.two}>
          <label className={s.field}><span>When do you need them?</span><input type="date" value={a.due} onChange={e => set({ due: e.target.value })} /></label>
          <label className={s.field}><span>Where do the ads lead?</span><select value={a.pageType} onChange={e => { const pageType = e.target.value as Answers['pageType']; set({ pageType, landing: pageType === 'home' ? homePage(brand.website) : '' }) }}>
            <option value="">Choose a page</option>{PAGE_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        </div>
        {a.pageType === 'product' && (chosen.length
          ? chosen.map(p => <label key={p.id} className={s.field}><span>Link for {p.name}</span><input type="url" value={p.url ?? ''} onChange={e => { const url = e.target.value; changeProduct(p.id, x => ({ ...x, url })) }} placeholder="https://" /></label>)
          : <p className={s.mu}>Choose your products first, and their links appear here.</p>)}
        {a.pageType && a.pageType !== 'product' && <label className={s.field}><span>Link to the {pageLabel(a.pageType).toLowerCase()}</span><input type="url" value={a.landing} onChange={e => set({ landing: e.target.value })} placeholder="https://" /></label>}
      </div>}

      {step === 4 && <div className={s.col16}>
        <Radios name="offer" legend="Is there an offer?" value={a.offerMode} options={[['none', 'No offer'], ['offer', 'Yes']]} onChange={v => set({ offerMode: v })} />
        {a.offerMode === 'offer' && <label className={s.field}><span>What is the offer? <small>Include the code, dates and any limits</small></span><textarea value={a.offer} onChange={e => set({ offer: e.target.value })} placeholder="20% off sitewide with NEWYEAR20, January 1 to 5, not valid on bundles" /></label>}
        <Radios name="price" legend="Can the ads show the price?" value={a.showPrice} options={[['yes', 'Yes'], ['no', 'No']]} onChange={v => set({ showPrice: v })} />
        <label className={s.field}><span>Is there a theme or moment? <small>Optional</small></span><input value={a.theme} maxLength={400} onChange={e => set({ theme: e.target.value })} placeholder="New Year" /></label>
      </div>}

      {step === 5 && <Inspiration requestId={requestId} brand={brand} competitors={competitors} setCompetitors={setCompetitors} a={a} set={set} now={() => latest.current.a} />}

      {step === 6 && <div className={s.col16}>
        {missing.filter(m => m.step < 6).length > 0 && <div className={`${s.box} ${s.boxBad}`}><b>Still to do before you can send</b>
          <ul>{missing.filter(m => m.step < 6).map((m, i) => <li key={i}>{m.text}. <button type="button" className={s.link} onClick={() => go(m.step)}>Go to {STEPS[m.step].toLowerCase()}</button></li>)}</ul></div>}
        <table className={s.words}><tbody>
          {([
            ['Brand', brand.name, 0], ['Talking to', audience?.name, 1], ['Tone', tone?.name, 1], ['Angle', angle?.name, 1],
            ['Products', chosen.map(p => (p.price ? `${p.name}, now ${money(p.price)}` : p.name)).join('\n'), 2],
            ['Ads', describeAds(a.ads, a.versions, a.sizes.length), 3], ['Needed by', a.due, 3], ['Leads to', [pageLabel(a.pageType), ...leadsTo(a, chosen)].filter(Boolean).join(', '), 3],
            ['Offer', a.offerMode === 'none' ? 'No offer' : a.offer, 4], ['Price in ads', a.showPrice === 'yes' ? 'Yes' : a.showPrice === 'no' ? 'No' : '', 4],
            ['Ideas', describeIdeas(a), 5],
          ] as [string, string | undefined, number][]).map(([k, v, n]) => <tr key={k}><th scope="row">{k}</th><td className={v ? s.pre : s.bad}>{v || 'Not filled in'}</td><td style={{ width: 70 }}><button type="button" className={s.link} onClick={() => go(n)} aria-label={`Change ${k.toLowerCase()}`}>Change</button></td></tr>)}
        </tbody></table>
        <label className={s.field}><span>Anything else we should know? <small>Optional</small></span><textarea value={a.note} onChange={e => set({ note: e.target.value })} /></label>
        <label className={s.opt}><input type="checkbox" checked={a.confirmed} onChange={e => set({ confirmed: e.target.checked })} />The products, offer and dates above are right.</label>
      </div>}

      {error && <p className={s.bad} role="alert">{error}</p>}
      <div className={s.end}>
        <div className={s.rowx}>
          {step > 0 && <button type="button" className="btn-secondary" onClick={() => go(step - 1)}>Back</button>}
          <button type="button" className={s.link} onClick={() => void remove()}>Delete draft</button>
        </div>
        {step < 6 ? <button type="button" className="btn-primary" disabled={gaps.length > 0} onClick={() => go(step + 1)}>Next: {STEPS[step + 1].toLowerCase()}</button>
          : <button type="button" className="btn-primary" disabled={sending} onClick={() => void send()}>{sending ? 'Sending…' : 'Send request'}</button>}
      </div>
    </>
  )
}

function Radios<T extends string>({ name, legend, value, options, onChange }: { name: string; legend: string; value: string; options: [T, string][]; onChange: (v: T) => void }) {
  return <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend style={{ fontWeight: 600, marginBottom: 6 }}>{legend}</legend>
    <div className={s.optsRow}>{options.map(([v, t]) => <label key={v} className={s.opt}><input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />{t}</label>)}</div></fieldset>
}

const OPTION_TEXT: Record<OptionKind, { name: string; body: string }> = {
  audience: { name: 'Women buying a gift for their partner', body: 'Who they are, what they want and what stops them' },
  tone: { name: 'Confident and warm', body: 'How it sounds, and what it never sounds like' },
  angle: { name: 'The gift he wouldn’t buy himself', body: 'What the ads lead with, and why this audience cares' },
}

function OptionPicker({ kind, title, hint, brandId, options, value, onPick, onAdded }: {
  kind: OptionKind; title: string; hint?: string; brandId: string; options: BrandOption[]; value: string; onPick: (id: string) => void; onAdded: (o: BrandOption) => void
}) {
  const mine = options.filter(o => o.kind === kind)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const min = OPTION_WORDS[kind]
  const save = async () => {
    setBusy(true); setError('')
    const r = await addBrandOption(brandId, kind, name, body).catch(() => ({ ok: false as const, error: 'Not saved. Try again.' }))
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    onAdded(r.option); onPick(r.option.id); setAdding(false); setName(''); setBody('')
  }
  return (
    <section className={`card ${s.col16}`}>
      <h3>{title}</h3>
      {hint && <p className={s.mu}>{hint}</p>}
      {mine.length > 0 ? <div className={s.opts}>{mine.map(o => <label key={o.id} className={s.opt}><input type="radio" name={kind} checked={value === o.id} onChange={() => onPick(o.id)} /><span><b>{o.name}</b><span className={`${s.mu} ${s.sm}`}>{o.body}</span></span></label>)}</div>
        : <p className={s.mu}>This brand has no saved {kind} yet. Add the first one, and it’s here for every request after this.</p>}
      {!adding ? <div><button type="button" className="btn-secondary" onClick={() => setAdding(true)}>+ New {kind}</button></div> : <div className={s.col16}>
        <label className={s.field}><span>Short name</span><input value={name} maxLength={120} onChange={e => setName(e.target.value)} placeholder={OPTION_TEXT[kind].name} /></label>
        <label className={s.field}><span>{OPTION_TEXT[kind].body} <small>{words(body)} of at least {min} words</small></span><textarea value={body} rows={5} onChange={e => setBody(e.target.value)} /></label>
        {error && <p className={s.bad} role="alert">{error}</p>}
        <div className={s.rowx}><button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : `Save ${kind}`}</button><button type="button" className="btn-secondary" onClick={() => setAdding(false)}>Cancel</button></div>
      </div>}
    </section>
  )
}

function Products({ requestId, brandId, store, note, products, chosen, onAdd, onRemove, onChange }: {
  requestId: string; brandId: string; store: StoreProduct[] | null; note: string; products: Product[]; chosen: string[]
  onAdd: (p: Product) => void; onRemove: (id: string) => void; onChange: (id: string, change: (p: Product) => Product) => void
}) {
  const [own, setOwn] = useState<string | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const key = (n: string) => n.trim().toLowerCase()
  const saved = products.filter(p => !chosen.includes(p.id))
  const fromStore = (store ?? []).filter(x => !products.some(p => key(p.name) === key(x.name)))
  const menu = [...saved.map(p => ({ v: `s:${p.id}`, name: p.name, pics: p.photos.length })), ...fromStore.map(p => ({ v: `w:${p.url}`, name: p.name, pics: p.photos.length }))].sort((x, y) => x.name.localeCompare(y.name))
  const pick = async (v: string) => {
    setError('')
    if (v.startsWith('s:')) { const p = products.find(x => x.id === v.slice(2)); if (p) onAdd(p); return }
    const p = fromStore.find(x => x.url === v.slice(2))
    if (p) await create(p)
  }
  // Typing the name of something the store sells adds the store's own product.
  const byHand = (name: string) => void create(inStore({ name, url: null }, store ?? []) ?? { name })
  const create = async (p: { name: string; url?: string; price?: string | null; photos?: string[]; features?: string[] }) => {
    setBusy('add')
    const r = await addProduct(brandId, p).catch(() => ({ ok: false as const, error: 'Could not add the product. Try again.' }))
    setBusy('')
    if (r.ok) { onAdd({ ...r.product, price: inStore(r.product, store ?? [])?.price ?? r.product.price }); setOwn(null) } else setError(r.error)
  }
  const upload = async (id: string, files: FileList | null) => {
    setError('')
    for (const f of Array.from(files ?? [])) {
      setBusy(id)
      const r = await uploadImage(requestId, f).catch(() => ({ ok: false as const, error: `${f.name} didn’t upload. Try again.` }))
      if (r.ok) onChange(id, p => ({ ...p, photos: [...p.photos, r.url].slice(0, 12) }))
      else setError(r.error)
    }
    setBusy('')
  }
  const list = chosen.map(id => products.find(p => p.id === id)).filter((p): p is Product => !!p)
  return (
    <div className={s.col16}>
      <div className={s.rowx}>
        <label className={s.field} style={{ flex: '1 1 320px' }}><span>Add a product</span>
          <select value="" disabled={busy === 'add'} onChange={e => void pick(e.target.value)}>
            <option value="">{busy === 'add' ? 'Adding…' : 'Choose from the list'}</option>
            <optgroup label="Has photos">{menu.filter(m => m.pics).map(m => <option key={m.v} value={m.v}>{m.name}</option>)}</optgroup>
            <optgroup label="No photos yet">{menu.filter(m => !m.pics).map(m => <option key={m.v} value={m.v}>{m.name}</option>)}</optgroup>
          </select></label>
        <button type="button" className="btn-secondary" style={{ alignSelf: 'flex-end' }} onClick={() => setOwn('')}>+ Add by hand</button>
      </div>
      {note && <p className={`${s.mu} ${s.sm}`} role="status">{note}</p>}
      {own !== null && <div className={s.rowx}><input aria-label="Product name" style={{ flex: '1 1 260px', width: 'auto' }} value={own} onChange={e => setOwn(e.target.value)} placeholder="Product name" /><button type="button" className="btn-primary" disabled={!own.trim() || busy === 'add'} onClick={() => byHand(own)}>Add</button><button type="button" className="btn-secondary" onClick={() => setOwn(null)}>Cancel</button></div>}
      {error && <p className={s.bad} role="alert">{error}</p>}
      {list.map(p => {
        const storePrice = inStore(p, store ?? [])?.price
        return (
        <article key={p.id} className={s.prod}>
          <div>
            {p.photos[0] ? <Zoom src={p.photos[0]} alt={p.name} className={s.photoMain} /> : <div className={s.empty} style={{ aspectRatio: 1 }}>No photo yet</div>}
            {p.photos.length > 0 && <div className={s.photos}>{p.photos.map((u, i) => <div key={u} className={s.ph}><Zoom src={u} alt={`${p.name}, photo ${i + 1}`} /><button type="button" className={s.phx} aria-label={`Remove photo ${i + 1} of ${p.name}`} onClick={() => onChange(p.id, x => ({ ...x, photos: x.photos.filter(y => y !== u) }))}>×</button></div>)}</div>}
            <label className="btn-secondary" style={{ marginTop: 10, display: 'inline-block', cursor: 'pointer' }}>{busy === p.id ? 'Uploading…' : 'Upload photos'}<input type="file" className={s.file} accept="image/png,image/jpeg,image/webp" multiple disabled={!!busy} onChange={e => { void upload(p.id, e.target.files) }} /></label>
          </div>
          <div className={s.col}>
            <div className={s.spread}><h3>{p.name}</h3><button type="button" className={s.link} onClick={() => onRemove(p.id)}>Remove</button></div>
            {storePrice
              ? <p><b>Current price</b> <span style={{ fontSize: 20, fontWeight: 700 }}>{money(storePrice)}</span> <span className={`${s.mu} ${s.sm}`}>From the store today</span></p>
              : <label className={s.field} style={{ maxWidth: 220 }}><span>Current price</span><input value={p.price ?? ''} maxLength={40} placeholder="$32" onChange={e => { const price = e.target.value; onChange(p.id, x => ({ ...x, price })) }} /></label>}
            <p className={`${s.mu} ${s.sm}`}>Selling points: what it has, and why the buyer cares. Points from the store can be wrong, so check them.</p>
            {(p.points.length ? p.points : [{ feature: '', benefit: '' }]).map((pt, i) => {
              const put = (patch: Partial<typeof pt>) => onChange(p.id, x => { const pts = x.points.length ? [...x.points] : [{ feature: '', benefit: '' }]; pts[i] = { ...pts[i], ...patch }; return { ...x, points: pts } })
              return <div key={i} className={s.point}>
                <textarea aria-label={`Feature ${i + 1} of ${p.name}`} value={pt.feature} placeholder="Full-grain Italian leather" onChange={e => put({ feature: e.target.value })} />
                <textarea aria-label={`Benefit ${i + 1} of ${p.name}`} value={pt.benefit} placeholder="Looks better every year he wears them" onChange={e => put({ benefit: e.target.value })} />
                <button type="button" className={s.link} aria-label={`Remove selling point ${i + 1}`} onClick={() => onChange(p.id, x => ({ ...x, points: x.points.filter((_, j) => j !== i) }))}>×</button>
              </div>
            })}
            <div><button type="button" className={s.link} onClick={() => onChange(p.id, x => ({ ...x, points: [...(x.points.length ? x.points : [{ feature: '', benefit: '' }]), { feature: '', benefit: '' }].slice(0, 12) }))}>+ Another selling point</button></div>
          </div>
        </article>
        )
      })}
    </div>
  )
}
