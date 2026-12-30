'use client'
import { useEffect, useRef, useState } from 'react'
import s from './requests.module.css'

/** A picture that opens full screen when clicked. */
export default function Zoom({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (open) ref.current?.showModal() }, [open])
  return (
    <>
      <button type="button" className={s.zoom} onClick={() => setOpen(true)} aria-label={`Open full screen: ${alt}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} className={className} loading="lazy" />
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
