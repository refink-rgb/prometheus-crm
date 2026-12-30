import type { Concept, Version } from '@/lib/requests/model'
import s from './requests.module.css'

/** A rough drawing of the ad with the real copy and product photo in place, so
 *  nobody reviews a blank box. It shows where things go, not the final design. */
export default function Sketch({ c, version }: { c: Concept; version: Version }) {
  const headline = version === 'A' ? c.headline_a : c.headline_b
  return (
    <div className={`${s.sk} ${s[`sk_${c.layout}`]}`} role="img" aria-label={`Sketch of version ${version}: ${headline || 'no headline yet'}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {c.layout === 'photo' && c.photo_url && <img src={c.photo_url} alt="" />}
      <div className={s.skT}>
        <b>{headline || 'Headline goes here'}</b>
        {c.small_text && <span>{c.small_text}</span>}
        {c.button && <i>{c.button}</i>}
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {c.layout !== 'photo' && c.photo_url && <img src={c.photo_url} alt="" />}
    </div>
  )
}
