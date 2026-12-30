'use client'
import { useState } from 'react'
import { adCode, adFileName, approvedRound, type Ad, type Concept, type Size } from '@/lib/requests/model'
import { Pics } from './Ads'
import { Pictures, Words } from './Brief'
import s from './requests.module.css'

const extOf = (path: string) => path.split('.').pop() ?? 'jpg'

/** The newest approved version of every ad, named and ready to download, then what the brief asked for beside what was made. */
export default function FinalAds({ ads, concepts, sizes, prefix }: { ads: Ad[]; concepts: Concept[]; sizes: Size[]; prefix: string }) {
  const [state, setState] = useState('')
  const [busy, setBusy] = useState(false)
  const done = ads.map(ad => ({ ad, r: approvedRound(ad) })).filter((x): x is { ad: Ad; r: NonNullable<typeof x.r> } => !!x.r)
  const files = done.flatMap(({ ad, r }) => r.files.map(f => ({ url: f.url, name: `${adFileName(prefix, ad.n, ad.version, f.size)}.${extOf(f.path)}` })))

  // Zipped here in the browser: a server answer over 4.5MB is refused, and twenty ads are far more.
  const zip = async () => {
    setBusy(true); setState('Getting the files…')
    try {
      const { default: JSZip } = await import('jszip')
      const z = new JSZip()
      let n = 0
      const queue = [...files]
      await Promise.all(Array.from({ length: 5 }, async () => {
        for (let f = queue.shift(); f; f = queue.shift()) {
          const r = await fetch(f.url)
          if (!r.ok) throw new Error(f.name)
          z.file(f.name, await r.blob())
          setState(`${++n} of ${files.length} files`)
        }
      }))
      const url = URL.createObjectURL(await z.generateAsync({ type: 'blob', compression: 'STORE' }))
      const a = document.createElement('a')
      a.href = url; a.download = `${prefix}.zip`; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setState(`${files.length} files downloaded`)
    } catch { setState('A file didn’t download, so nothing was saved. Try again.') }
    setBusy(false)
  }
  if (!done.length) return <p className={s.mu}>Approved ads appear here.</p>
  const all = done.length === ads.length
  return (
    <div className={s.col16}>
      <div className={s.spread}><p>{done.length} of {ads.length} ads approved.</p><div className={s.rowx}><span role="status" className={s.mu}>{state}</span><button type="button" className="btn-primary" disabled={busy} onClick={() => void zip()}>{busy ? 'Downloading…' : `Download all ${files.length} files`}</button></div></div>
      <div className={s.finals}>{done.map(({ ad, r }) => <article key={ad.id} className={`card ${s.col}`} style={{ padding: 16 }}>
        <h3>{adCode(ad.n, ad.version)}</h3><Pics files={r.files} sizes={sizes} code={adCode(ad.n, ad.version)} />
        {r.files.map(f => { const name = `${adFileName(prefix, ad.n, ad.version, f.size)}.${extOf(f.path)}`; return <a key={f.size} className={s.link} href={`${f.url}?download=${encodeURIComponent(name)}`} download={name} style={{ overflowWrap: 'anywhere' }}>{name}</a> })}
      </article>)}</div>
      <section className={s.col16} id="output" style={{ marginTop: 16 }}>
        <h2>Output brief</h2>
        {!all ? <p className={s.mu}>Once every ad is approved, the brief appears here next to the ads made from it.</p> : concepts.map(c => <article key={c.id} className={`card ${s.col16}`}>
          <div><h3>Concept {c.n}. {c.name}</h3><p className={s.mu}>{c.why}</p></div>
          <div className={s.cmp}><div className={s.col}><h4>The brief</h4><Pictures c={c} /></div>
            <div className={s.col}><h4>What we made</h4>{done.filter(x => x.ad.concept_id === c.id).map(({ ad, r }) => <Pics key={ad.id} files={r.files} sizes={sizes} code={adCode(ad.n, ad.version)} />)}</div></div>
          <Words c={c} />
        </article>)}
      </section>
    </div>
  )
}
