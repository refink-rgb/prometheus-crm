'use client'
// One tab per round. The maker uploads and checks, then the client lead
// and after them the strategist see the same page with the checks beside each ad.

import { useRef, useState, type RefObject } from 'react'
import { useRouter } from 'next/navigation'
import { attachAdFile, reviewAd, saveChecks, sendAds, sendAdsReview, type AdStage } from '@/lib/requests/actions'
import { imageSize, uploadImage } from '@/lib/requests/upload'
import { adCode, adFileName, adFromFileName, checksDone, headline, numberPins, productPhotos, roundBefore, roundLabel, roundOf, roundReady, sizeOf, toAnswer, toReview, type Ad, type Check, type Comment, type Concept, type Product, type Round, type Size } from '@/lib/requests/model'
import { CommentList, Comments, Reply, SendBar, useDrafts, Verdict } from './ReviewBits'
import Pics from './Pics'
import Zoom from './Zoom'
import s from './requests.module.css'

interface Props { requestId: string; round: number; live: boolean; status: string; sizes: Size[]; prefix: string; ads: Ad[]; concepts: Concept[]; products: Product[]; comments: Comment[]; canEdit: boolean; stage: AdStage | null; leadPassedAt: string | null; makerId: string | null }

type Saving = RefObject<Map<string, Promise<{ ok: true } | { ok: false; error: string }>>>

export default function Ads({ requestId, round, live, status, sizes, prefix, ads, concepts, products, comments, canEdit, stage, leadPassedAt, makerId }: Props) {
  const drafts = useDrafts(requestId)
  // The strategist also gets ads the lead passed in an earlier round, so nothing skips their check.
  const list = live && status === 'ads_review' ? toReview(ads, 'strategist', round, leadPassedAt) : ads.map(ad => ({ ad, r: roundOf(ad, round) })).filter((x): x is { ad: Ad; r: Round } => !!x.r)
  const making = live && status === 'making' && canEdit
  const reviewing = live && !!stage
  const saving = useRef(new Map<string, Promise<{ ok: true } | { ok: false; error: string }>>())
  const open = making ? list.reduce((n, x) => n + toAnswer(x.ad, x.r.round, comments, makerId).filter(c => !c.reply).length, 0) : 0
  const concept = (ad: Ad) => concepts.find(c => c.id === ad.concept_id)
  if (live && status === 'making' && !canEdit) {
    return <div className={s.box}><b>The ads are being made.</b><p>{list.filter(x => roundReady(x.r, sizes)).length} of {list.length} are made and checked. You’ll get a notification when they’re all ready.</p></div>
  }
  return (
    <div className={s.col16}>
      <p className={s.mu}>{making ? 'Upload each ad and answer the checks. The client lead and the strategist see your answers beside the ad.' : 'Each ad has our checks beside it. ✓ means it passed, ✕ means it didn’t. Click a picture to see it full screen.'}</p>
      {making && <BulkUpload {...{ requestId, sizes, prefix, list }} />}
      {list.map(({ ad, r }) => {
        const c = concept(ad), code = adCode(ad.n, ad.version), before = roundBefore(ad, r.round), mark = stage === 'lead' ? r.lead : r.review
        const mine = comments.filter(x => x.round_id === r.id), asked = before ? comments.filter(x => x.round_id === before.id) : [], answer = making ? toAnswer(ad, r.round, comments, makerId) : []
        return (
          <article key={r.id} id={`ad${code}`} className={s.ad} style={before ? { gridTemplateColumns: 'minmax(0,1fr)' } : undefined}>
            <div className={s.col16}>
              <div><h3>{code}. {(c && headline(c, ad.version)) || c?.name}</h3><p className={`${s.mu} ${s.sm}`}>Concept {ad.n}, {c?.name}</p></div>
              {asked.length > 0 && <div className={s.quote}><b>{before?.client === 'reject' ? 'The client rejected this ad. Start it over.' : 'What was asked for'}</b>{making && <p className={`${s.mu} ${s.sm}`}>Reply to each comment with what you did about it. You can’t send the ads until every one has a reply.</p>}
                <CommentList comments={asked} reply={making ? c => (answer.some(a => a.id === c.id) ? <Reply requestId={requestId} c={c} onSaving={p => saving.current.set(c.id, p)} /> : null) : undefined} /></div>}
              {before ? <div className={s.cmp}>
                <div className={s.col}><h4>Before</h4><Pics files={before.files} sizes={sizes} code={code} pins={numberPins(asked)} /></div>
                <div className={s.col}><h4>{roundLabel(r.round)}</h4><Pics files={r.files} sizes={sizes} code={code} pins={numberPins(mine)} /></div>
              </div> : <Pics files={r.files} sizes={sizes} code={code} pins={numberPins(mine)} />}
              <ProductPhotos {...productPhotos(c?.photo_url, products)} />
            </div>
            <div className={s.col16}>
              {making ? <CheckEditor requestId={requestId} r={r} code={code} saving={saving} />
                : <ul className={s.checks}>{r.checks.map(k => k.pass === null ? null : <li key={k.q}><span className={`${s.mark} ${k.pass ? s.good : s.bad}`} role="img" aria-label={k.pass ? 'Passed' : 'Did not pass'}>{k.pass ? '✓' : '✕'}</span><div><b>{k.q}</b>{k.note && <p className={s.pre}>{k.note}</p>}</div></li>)}</ul>}
              {!making && <div className={s.col}>
                <h4>{reviewing ? `Your review of ${code}` : 'Review'}</h4>
                {reviewing ? <Verdict label={`Ad ${code}`} value={mark} disabled={false} onPick={v => reviewAd(requestId, stage!, r.id, v)} />
                  : <ul className={s.checks}>{([['Client lead', r.lead], ['Strategist', r.review], ...(r.client ? [['Client', r.client] as const] : [])] as const).map(([w, v]) =>
                    <li key={w} style={{ display: 'block' }}>{w}: <span className={v === 'ok' ? s.good : s.mu}>{v === 'ok' ? '✓ Approved' : v === 'fix' ? 'Needs changes' : v === 'reject' ? 'Rejected' : 'Not reviewed yet'}</span></li>)}</ul>}
              </div>}
              {(!making || mine.length > 0) && <Comments id={r.id} about={{ roundId: r.id }} comments={mine} drafts={drafts} hint={reviewing ? 'Say what to change' : 'Add a comment'} />}
            </div>
          </article>
        )
      })}
      {making && <SendBar progress={`${list.filter(x => roundReady(x.r, sizes)).length} of ${list.length} ads made and checked${open ? `, ${open} comment${open === 1 ? '' : 's'} to reply to` : ''}`} label="Send to the client lead"
        before={async () => { for (const p of saving.current.values()) { const r = await p; if (!r.ok) return r } return { ok: true } }} onSend={() => sendAds(requestId)} />}
      {reviewing && <SendBar progress={`${list.filter(x => (stage === 'lead' ? x.r.lead : x.r.review)).length} of ${list.length} ads marked`} label="Send my review" before={drafts.postAll} onSend={() => sendAdsReview(requestId, stage!)}
        confirm={{ title: 'Send these ads to the client?', body: n => `You approved ${n === 1 ? 'the ad' : `all ${n} ads`}. ${n === 1 ? 'It goes' : 'They go'} to the client for review as soon as you confirm.`, yes: 'Yes, send to the client', onYes: () => sendAdsReview(requestId, stage!, true) }} />}
    </div>
  )
}

function ProductPhotos({ name, urls }: { name: string; urls: string[] }) {
  if (!urls.length) return <p className={`${s.mu} ${s.sm}`}>There are no product photos to compare this ad with.</p>
  return <div className={s.col}>
    <h4>Product photos{name && <span className={s.mu}>: {name}</span>}</h4>
    <p className={`${s.mu} ${s.sm}`}>Check that the product in the ad matches these.</p>
    <div className={s.compare}>{urls.map((u, i) => <Zoom key={u} src={u} alt={`${name || 'Product'}, photo ${i + 1}`} />)}</div>
  </div>
}

function BulkUpload({ requestId, sizes, prefix, list }: { requestId: string; sizes: Size[]; prefix: string; list: { ad: Ad; r: Round }[] }) {
  const router = useRouter()
  const [state, setState] = useState('')
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const add = async (files: File[]) => {
    if (!files.length) return
    setBusy(true); setProblems([])
    const bad: string[] = []
    const seen = new Set<string>()
    const jobs: { file: File; roundId: string; size: Size }[] = []
    for (const file of files) {
      const who = adFromFileName(file.name), dim = await imageSize(file), size = dim && sizeOf(dim.width, dim.height)
      const target = who && list.find(x => x.ad.n === who.n && x.ad.version === who.version)
      if (!who) bad.push(`${file.name}: the name has to end in the ad’s number, like 04B.`)
      else if (!target) bad.push(`${file.name}: there is no ad ${adCode(who.n, who.version)} in this round.`)
      else if (!dim) bad.push(`${file.name}: this isn’t a picture we can open.`)
      else if (!size || !sizes.includes(size)) bad.push(`${file.name}: ${dim.width} by ${dim.height} isn’t one of the sizes asked for (${sizes.join(', ')}).`)
      else if (seen.has(target.r.id + size)) bad.push(`${file.name}: another file you chose is also ${adCode(who.n, who.version)} in ${size}. Only the first was used.`)
      else { seen.add(target.r.id + size); jobs.push({ file, roundId: target.r.id, size }) }
    }
    let done = 0, saved = 0
    const queue = [...jobs]
    const worker = async () => {
      for (let j = queue.shift(); j; j = queue.shift()) {
        const job = j
        const up = await uploadImage(requestId, job.file).catch(() => ({ ok: false as const, error: `${job.file.name} didn’t upload. Try again.` }))
        const r = up.ok ? await attachAdFile(requestId, job.roundId, job.size, up.path).catch(() => ({ ok: false as const, error: 'it wasn’t saved. Try again.' })) : up
        if (r.ok) saved++; else bad.push(up.ok ? `${job.file.name}: ${r.error}` : r.error)
        setState(`Uploading ${++done} of ${jobs.length}`)
      }
    }
    await Promise.all([worker(), worker(), worker()])
    setBusy(false); setProblems(bad); setState(`${saved} of ${files.length} file${files.length === 1 ? '' : 's'} added`)
    router.refresh()
  }
  const first = list[0]
  return (
    <section className={`card ${s.col}`} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!busy) void add(Array.from(e.dataTransfer.files)) }}>
      <h3>Upload the ads</h3>
      <p>Choose or drop all the files at once. Each one goes to the right ad by its name{first && <>, like <b>{adFileName(prefix, first.ad.n, first.ad.version, sizes[0])}.jpg</b></>}. The size is read from the picture. Uploading an ad again replaces it.</p>
      <div className={s.rowx}><label className="btn-primary" style={{ cursor: 'pointer', color: '#fff' }}>{busy ? 'Uploading…' : 'Choose files'}<input type="file" className={s.file} multiple disabled={busy} accept="image/png,image/jpeg,image/webp" onChange={e => { void add(Array.from(e.target.files ?? [])); e.target.value = '' }} /></label><span role="status" className={s.mu}>{state}</span></div>
      {problems.length > 0 && <div className={`${s.box} ${s.boxBad}`} role="alert"><b>These weren’t added</b><ul>{problems.map(p => <li key={p}>{p}</li>)}</ul></div>}
    </section>
  )
}

function CheckEditor({ requestId, r, code, saving }: { requestId: string; r: Round; code: string; saving: Saving }) {
  const router = useRouter()
  const [checks, setChecks] = useState<Check[]>(r.checks)
  const [error, setError] = useState('')
  const latest = useRef(checks)
  // Saved whole and in order: each save waits for the one before it.
  const save = () => {
    const before = saving.current.get(r.id) ?? Promise.resolve({ ok: true as const })
    const next = before.then(() => saveChecks(requestId, r.id, latest.current)).catch(() => ({ ok: false as const, error: 'The checks weren’t saved. Try again.' }))
    saving.current.set(r.id, next)
    void next.then(x => { setError(x.ok ? '' : x.error); if (x.ok) router.refresh() })
  }
  const set = (i: number, patch: Partial<Check>, now: boolean) => {
    latest.current = latest.current.map((c, j) => (j === i ? { ...c, ...patch } : c))
    setChecks(latest.current)
    if (now) save()
  }
  return (
    <div className={s.col}>
      <div className={s.spread}><h4>Checks for {code}</h4>{checksDone(checks) && <span className={s.good}>✓ All answered</span>}</div>
      {checks.map((c, i) => <div key={c.q} className={s.col} style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
        <div className={s.spread}><span style={{ flex: '1 1 200px' }}>{c.q}</span><div className={s.passfail}>{([[true, '✓ Yes'], [false, '✕ No']] as const).map(([v, t]) => <button key={t} type="button" aria-pressed={c.pass === v} aria-label={`${t.slice(2)}: ${c.q}`} onClick={() => set(i, { pass: v }, true)}>{t}</button>)}</div></div>
        {c.pass !== null && <input aria-label={`Note: ${c.q}`} value={c.note} maxLength={1000} placeholder={c.pass ? 'Add a note (optional)' : 'What is wrong, and what should it be?'} onChange={e => set(i, { note: e.target.value }, false)} onBlur={() => { if (latest.current[i].note !== r.checks[i].note) save() }} />}
      </div>)}
      {error && <p className={s.bad} role="alert">{error}</p>}
    </div>
  )
}
