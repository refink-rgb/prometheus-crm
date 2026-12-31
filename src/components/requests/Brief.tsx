'use client'
// The brief. The maker writes it, the strategist approves it concept by concept.

import { Fragment, useRef, useState, type RefObject } from 'react'
import { useRouter } from 'next/navigation'
import { addQuestion, answerQuestion, removeQuestion, reviewConcept, saveConcept, sendBrief, sendBriefReview, type ConceptPatch } from '@/lib/requests/actions'
import { uploadImage } from '@/lib/requests/upload'
import { conceptMissing, headline, headlineKey, LAYOUTS, type Comment, type Concept, toAnswerInBrief, type Question } from '@/lib/requests/model'
import { CommentList, Comments, Reply, SendBar, useDrafts, Verdict } from './ReviewBits'
import Sketch from './Sketch'
import Zoom from './Zoom'
import type { PastNote, Rule } from '@/lib/requests/rules'
import Rules from './Rules'
import s from './requests.module.css'

interface Props { requestId: string; status: string; concepts: Concept[]; comments: Comment[]; questions: Question[]; photos: { url: string; name: string }[]; said: { rules: Rule[]; past: PastNote[] }; canEdit: boolean; canReview: boolean; makerId: string | null }

export default function Brief({ requestId, status, concepts, comments, questions, photos, said, canEdit, canReview, makerId }: Props) {
  const drafts = useDrafts(requestId)
  const editing = status === 'brief' && canEdit
  const reviewing = status === 'brief_review' && canReview
  const about = (c: Concept) => comments.filter(x => x.concept_id === c.id)
  const marked = concepts.filter(c => c.review).length
  const written = concepts.filter(c => !conceptMissing(c).length).length
  const answer = (c: Concept) => toAnswerInBrief(c, comments, makerId), open = editing ? concepts.flatMap(answer).filter(x => !x.reply).length : 0
  // Edits still on their way to the server, flushed before the brief is sent.
  const saving = useRef(new Map<string, () => Promise<{ ok: true } | { ok: false; error: string }>>())
  return (
    <div className={s.col16}>
      {(said.rules.length > 0 || said.past.length > 0) && <Rules {...said} />}
      <Questions {...{ requestId, questions, editing, reviewing }} />
      {concepts.map(c => editing && c.review !== 'ok'
        ? <ConceptEditor key={c.id} {...{ requestId, c, photos, comments: about(c), answer: answer(c), saving }} />
        : <article key={c.id} id={`c${c.n}`} className={s.concept}>
          <div className={s.col16}>
            <h3>Concept {c.n}. {c.name || 'Not written yet'}</h3>
            {c.why && <p className={s.pre}>{c.why}</p>}
            <Pictures c={c} />
            <Words c={c} />
            <div className={s.two}>{([['What we take from the reference', c.take], ['What we change', c.change], ['Notes for the designer', c.notes]] as const).filter(x => x[1].trim()).map(([k, v]) => <div key={k}><h4>{k}</h4><p className={s.pre}>{v}</p></div>)}</div>
          </div>
          <aside className={s.col16}>
            <h4>{reviewing ? `Your review of concept ${c.n}` : 'Review'}</h4>
            {reviewing ? <Verdict label={`Concept ${c.n}`} value={c.review} disabled={false} onPick={v => reviewConcept(requestId, c.id, v)} />
              : <p className={c.review === 'ok' ? s.good : s.mu}>{c.review === 'ok' ? '✓ Approved' : c.review === 'fix' ? 'Needs changes' : 'Not reviewed yet'}</p>}
            <Comments id={c.id} about={{ conceptId: c.id }} comments={about(c)} drafts={drafts} hint={reviewing ? 'Say what to change' : 'Add a comment'} />
          </aside>
        </article>)}
      {editing && <SendBar progress={`${written} of ${concepts.length} concepts written${open ? `, ${open} comment${open === 1 ? '' : 's'} to reply to` : ''}`} label="Send the brief for review"
        before={async () => { for (const f of saving.current.values()) { const r = await f(); if (!r.ok) return r } return { ok: true } }} onSend={() => sendBrief(requestId)} />}
      {reviewing && <SendBar progress={`${marked} of ${concepts.length} concepts marked`} label="Send my review" before={drafts.postAll} onSend={() => sendBriefReview(requestId)} />}
    </div>
  )
}

export function Pictures({ c }: { c: Concept }) {
  return (
    <div className={s.tri}>
      <figure><figcaption>Reference ad{c.reference_label && <span className={s.mu}>: {c.reference_label}</span>}</figcaption>{c.reference_url ? <Zoom src={c.reference_url} alt={`Reference for concept ${c.n}`} className={s.ref} /> : <div className={s.empty} style={{ aspectRatio: '4 / 5' }}>No reference yet</div>}</figure>
      {c.versions.map(v => <figure key={v}><figcaption>Sketch, version {v}</figcaption><Sketch c={c} version={v} /></figure>)}
    </div>
  )
}
export function Words({ c }: { c: Concept }) {
  return <table className={s.words}><tbody>
    {([...c.versions.map(v => [`Headline, version ${v}`, headline(c, v)]), ['Small text', c.small_text], ['Button', c.button]] as [string, string][]).filter(([, v]) => v)
      .map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}
  </tbody></table>
}

function ConceptEditor({ requestId, c, photos, comments, answer, saving }: { requestId: string; c: Concept; photos: { url: string; name: string }[]; comments: Comment[]; answer: Comment[]; saving: RefObject<Map<string, () => Promise<{ ok: true } | { ok: false; error: string }>>> }) {
  const [d, setD] = useState(c)
  const [state, setState] = useState('')
  const [error, setError] = useState('')
  const waiting = useRef<ConceptPatch>({})
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flush = async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    clearTimeout(timer.current)
    const patch = waiting.current
    if (!Object.keys(patch).length) return { ok: true }
    waiting.current = {}
    setState('Saving…')
    const r = await saveConcept(requestId, c.id, patch).catch(() => ({ ok: false as const, error: 'Not saved. Check your connection.' }))
    if (r.ok) { setState('Saved'); setError('') } else { waiting.current = { ...patch, ...waiting.current }; setState(''); setError(r.error) }
    return r
  }
  const set = (patch: ConceptPatch) => {
    setD(x => ({ ...x, ...patch } as Concept))
    waiting.current = { ...waiting.current, ...patch }
    saving.current.set(c.id, flush)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush(), 700)
  }
  const upload = async (file: File | undefined, key: 'reference_url' | 'photo_url') => {
    if (!file) return
    setState('Uploading…'); setError('')
    const r = await uploadImage(requestId, file).catch(() => ({ ok: false as const, error: 'That didn’t upload. Try again.' }))
    if (r.ok) set({ [key]: r.url }); else { setState(''); setError(r.error) }
  }
  const field = (k: keyof ConceptPatch & keyof Concept, label: string, hint = '', area = false) => (
    <label className={s.field}><span>{label}</span>{area ? <textarea value={String(d[k] ?? '')} placeholder={hint} onChange={e => set({ [k]: e.target.value })} /> : <input value={String(d[k] ?? '')} placeholder={hint} onChange={e => set({ [k]: e.target.value })} />}</label>
  )
  const missing = conceptMissing(d)
  const pics = photos.some(p => p.url === d.photo_url) || !d.photo_url ? photos : [{ url: d.photo_url, name: 'Uploaded' }, ...photos]
  return (
    <article id={`c${c.n}`} className={s.concept}>
      <div className={s.col16}>
        <div className={s.spread}><h3>Concept {c.n}</h3><span role="status" className={`${s.sm} ${s.mu}`}>{state}</span></div>
        <Pictures c={d} />
        <div className={s.rowx}>
          <label className="btn-secondary" style={{ cursor: 'pointer' }}>{d.reference_url ? 'Change the reference' : 'Upload a reference'}<input type="file" className={s.file} accept="image/png,image/jpeg,image/webp" onChange={e => void upload(e.target.files?.[0], 'reference_url')} /></label>
          <select aria-label={`Layout of concept ${c.n}`} style={{ width: 'auto' }} value={d.layout} onChange={e => set({ layout: e.target.value })}>{LAYOUTS.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}</select>
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend style={{ fontWeight: 600, marginBottom: 6 }}>Product photo</legend>
          <div className={s.rowx}>{pics.map(p => <label key={p.url} className={s.opt} style={{ padding: 6 }}><input type="radio" name={`ph${c.id}`} checked={d.photo_url === p.url} onChange={() => set({ photo_url: p.url })} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={p.name} width={56} height={56} style={{ objectFit: 'contain', background: '#fff', borderRadius: 4 }} /></label>)}
            <label className="btn-secondary" style={{ cursor: 'pointer' }}>Upload another<input type="file" className={s.file} accept="image/png,image/jpeg,image/webp" onChange={e => void upload(e.target.files?.[0], 'photo_url')} /></label></div>
        </fieldset>
        {field('name', 'Name', 'One tall shoe, one big line')}
        {field('why', 'Why it should work', 'The shoe fills the ad, so quality is the first thing she sees', true)}
        <div className={s.two}>{c.versions.map(v => <Fragment key={v}>{field(headlineKey(v), `Headline, version ${v}`)}</Fragment>)}{field('small_text', 'Small text')}{field('button', 'Button')}</div>
        {field('reference_label', 'Where the reference is from')}
        <div className={s.two}>{field('take', 'What we take from the reference', '', true)}{field('change', 'What we change', '', true)}</div>
        {field('notes', 'Notes for the designer', '', true)}
        {error && <p className={s.bad} role="alert">{error}</p>}
      </div>
      <aside className={s.col16}>
        <div><h4>Still needed</h4>{missing.length ? <ul style={{ paddingLeft: 18, listStyle: 'disc' }}>{missing.map(m => <li key={m}>{m.charAt(0).toUpperCase() + m.slice(1)}</li>)}</ul> : <p className={s.good}>✓ Ready to send</p>}</div>
        {comments.length > 0 && <div><h4>{c.review === 'fix' ? 'The strategist wants this changed' : 'Comments'}</h4>{answer.length > 0 && <p className={`${s.mu} ${s.sm}`}>Reply to each comment with what you did about it. You can’t send the brief until every one has a reply.</p>}
          <CommentList comments={comments} reply={x => (answer.some(a => a.id === x.id) ? <Reply requestId={requestId} c={x} onSaving={p => saving.current.set(`reply:${x.id}`, () => p)} /> : null)} /></div>}
      </aside>
    </article>
  )
}

function Questions({ requestId, questions, editing, reviewing }: { requestId: string; questions: Question[]; editing: boolean; reviewing: boolean }) {
  const router = useRouter()
  const [text, setText] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!questions.length && !editing) return null
  const run = async (f: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: () => void) => {
    setBusy(true); setError('')
    const r = await f().catch(() => ({ ok: false as const, error: 'That didn’t save. Try again.' }))
    setBusy(false)
    if (r.ok) { done?.(); router.refresh() } else setError(r.error)
  }
  return (
    <section className={`card ${s.col16}`}>
      <h3>{reviewing ? 'Decisions we need from you' : 'Questions for the strategist'}</h3>
      {questions.map(q => <div key={q.id} className={s.col}>
        <div className={s.spread}><b>{q.question}</b>{editing && !q.answer && <button type="button" className={s.link} disabled={busy} onClick={() => void run(() => removeQuestion(requestId, q.id))}>Remove</button>}</div>
        {reviewing ? <div className={s.rowx}><input aria-label={`Answer: ${q.question}`} style={{ flex: 1 }} value={answers[q.id] ?? q.answer ?? ''} onChange={e => setAnswers(a => ({ ...a, [q.id]: e.target.value }))} />
          {answers[q.id] !== undefined && answers[q.id] !== (q.answer ?? '') ? <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(() => answerQuestion(requestId, q.id, answers[q.id]))}>Save answer</button> : q.answer && <span className={s.good}>✓ Saved</span>}</div>
          : <p className={q.answer ? '' : s.mu}>{q.answer ? `${q.answered_by}: ${q.answer}` : 'No answer yet'}</p>}
      </div>)}
      {editing && <div className={s.rowx}><input aria-label="New question" style={{ flex: 1 }} value={text} placeholder="Who confirms the price with the client?" onChange={e => setText(e.target.value)} /><button type="button" className="btn-secondary" disabled={busy || !text.trim()} onClick={() => void run(() => addQuestion(requestId, text), () => setText(''))}>Add question</button></div>}
      {error && <p className={s.bad} role="alert">{error}</p>}
    </section>
  )
}
