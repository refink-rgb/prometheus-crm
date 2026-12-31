'use client'
import { useEffect, useRef, useState } from 'react'
import s from './requests.module.css'

/** A picture that opens full screen when clicked. With `label` it is a text button instead. */
export default function Zoom({ src, alt, className, label }: { src: string; alt: string; className?: string; label?: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (open) ref.current?.showModal() }, [open])
  return (
    <>
      <button type="button" className={label ? s.link : s.zoom} onClick={() => setOpen(true)} aria-label={`Open full screen: ${alt}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {label ?? <img src={src} alt={alt} className={className} loading="lazy" />}
      </button>
      {open && (
        <dialog ref={ref} className={s.dlg} aria-label={alt} onClose={() => setOpen(false)} onClick={() => ref.current?.close()}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={alt} />
          <button type="button">Close</button>
        </dialog>
      )}
    </>
  )
}
