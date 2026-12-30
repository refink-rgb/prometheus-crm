import { SIZES, type AdFile, type Pin, type Size } from '@/lib/requests/model'
import Zoom from './Zoom'
import s from './requests.module.css'

/** Every size side by side, drawn at the same height. `pin` is the spot a client marked; `onPin` lets them mark one. */
export default function Pics({ files, sizes, code, pin, onPin }: { files: AdFile[]; sizes: Size[]; code: string; pin?: Pin | null; onPin?: (p: Pin) => void }) {
  return <div className={s.pics}>{SIZES.filter(z => sizes.includes(z.id)).map(z => {
    const f = files.find(x => x.size === z.id)
    return <figure key={z.id} style={{ flex: `${z.ratio} 1 0`, maxWidth: z.ratio * 480 }}><figcaption>{z.id}</figcaption>{f ? <div className={s.pinned}>
      {onPin ? <button type="button" className={s.zoom} style={{ cursor: 'crosshair' }} aria-label={`Mark a spot on ad ${code} in ${z.id}`} onClick={e => {
        const b = e.currentTarget.getBoundingClientRect()
        // A keyboard press has no position, so it marks the middle.
        onPin(e.detail ? { size: z.id, x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height } : { size: z.id, x: .5, y: .5 })
      }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={f.url} alt={`Ad ${code} in ${z.id}`} /></button> : <Zoom src={f.url} alt={`Ad ${code} in ${z.id}`} />}
      {pin?.size === z.id && <span className={s.pin} style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} role="img" aria-label="The spot the client marked" />}
    </div> : <div className={s.empty} style={{ aspectRatio: z.ratio }}>Not uploaded</div>}</figure>
  })}</div>
}
