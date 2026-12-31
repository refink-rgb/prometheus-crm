import { SIZES, type AdFile, type Pin, type Size } from '@/lib/requests/model'
import Zoom from './Zoom'
import s from './requests.module.css'

/** Every size side by side, drawn at the same height. `pins` are the numbered spots a client marked.
 *  With `onPin` a click on a picture marks a spot, and full screen gets its own button. */
export default function Pics({ files, sizes, code, pins = [], onPin, tall }: { files: AdFile[]; sizes: Size[]; code: string; pins?: { pin: Pin | null; n: number | null }[]; onPin?: (p: Pin) => void; tall?: boolean }) {
  return <div className={s.pics}>{SIZES.filter(z => sizes.includes(z.id)).map(z => {
    const f = files.find(x => x.size === z.id), alt = `Ad ${code} in ${z.id}`
    return <figure key={z.id} style={{ flex: `${z.ratio} 1 0`, maxWidth: z.ratio * (tall ? 620 : 480) }}><figcaption>{z.id}{f && onPin && <Zoom src={f.url} alt={alt} label="Full screen" />}</figcaption>{f ? <div className={s.pinned}>
      {onPin ? <button type="button" className={s.zoom} style={{ cursor: 'crosshair' }} aria-label={`Drop a pin on ad ${code} in ${z.id}`} onClick={e => {
        const b = e.currentTarget.getBoundingClientRect()
        // A keyboard press has no position, so it marks the middle.
        onPin(e.detail ? { size: z.id, x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height } : { size: z.id, x: .5, y: .5 })
      }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={f.url} alt={alt} loading="lazy" style={{ aspectRatio: z.ratio }} /></button> : <Zoom src={f.url} alt={alt} />}
      {pins.map(({ pin, n }) => pin?.size === z.id && <span key={n} className={s.pin} style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} role="img" aria-label={`Pin ${n} from the client`}>{n}</span>)}
    </div> : <div className={s.empty} style={{ aspectRatio: z.ratio }}>Not uploaded</div>}</figure>
  })}</div>
}
