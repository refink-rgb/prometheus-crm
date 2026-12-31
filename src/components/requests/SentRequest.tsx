import { describeAds, leadsTo, money, pageLabel, safeUrl, type Answers, type Snapshot } from '@/lib/requests/model'
import type { RequestRow } from '@/lib/requests/server'
import Zoom from './Zoom'
import s from './requests.module.css'

/** What the strategist asked for, as it was when they sent it. */
export default function SentRequest({ request, answers: a, snapshot }: { request: RequestRow; answers: Answers; snapshot: Snapshot | null }) {
  const rows: [string, React.ReactNode][] = [
    ['Talking to', snapshot?.audience && <><b>{snapshot.audience.name}</b><br />{snapshot.audience.body}</>],
    ['Tone', snapshot?.tone && <><b>{snapshot.tone.name}</b><br />{snapshot.tone.body}</>],
    ['Angle', snapshot?.angle && <><b>{snapshot.angle.name}</b><br />{snapshot.angle.body}</>],
    ['Ads', describeAds(request.ad_count, a.versions, request.sizes.length)],
    ['Sizes', request.sizes.join(', ')],
    ['Leads to', <>{pageLabel(a.pageType)}{leadsTo(a, snapshot?.products ?? []).map(u => <span key={u}><br /><a className={s.link} href={u} target="_blank" rel="noreferrer">{u}</a></span>)}</>],
    ['Offer', a.offerMode === 'offer' ? a.offer : 'No offer'],
    ['Price in ads', a.showPrice === 'yes' ? 'Yes' : 'No'],
    ['Theme', a.theme],
    ['Note', a.note],
  ]
  return (
    <div className={s.col16}>
      <table className={s.words}><tbody>{rows.filter(r => r[1]).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td className={s.pre}>{v}</td></tr>)}</tbody></table>
      <h2>Products</h2>
      {snapshot?.products.map(p => <article key={p.id} className={s.prod}>
        <div>{p.photos[0] && <Zoom src={p.photos[0]} alt={p.name} className={s.photoMain} />}</div>
        <div className={s.col}><h3>{p.name}</h3>{p.price && <p className={s.mu}>Price when this was sent: {money(p.price)}</p>}<table className={s.words}><tbody>{p.points.map((x, i) => <tr key={i}><th scope="row" style={{ width: '45%' }}>{x.feature}</th><td>{x.benefit}</td></tr>)}</tbody></table></div>
      </article>)}
      <h2>Ideas</h2>
      <div className={s.gal}>
        {a.picks.map(p => <div key={p.id} className={s.ga}><Zoom src={p.image} alt={p.label || 'Picked ad'} /><div><span className={s.sm}><b>{p.label}</b>{p.keep && <><br />{p.keep}</>}</span></div></div>)}
        {a.ideas.map((x, i) => <div key={i} className={s.ga}>{x.image && <Zoom src={x.image} alt={`Own idea ${i + 1}`} />}<div><span className={`${s.sm} ${s.pre}`}><b>Own idea {i + 1}</b><br />{x.desc}{safeUrl(x.link) && <><br /><a className={s.link} href={safeUrl(x.link)} target="_blank" rel="noreferrer">Open the link</a></>}</span></div></div>)}
      </div>
    </div>
  )
}
