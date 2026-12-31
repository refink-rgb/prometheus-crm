'use client'
import { useState } from 'react'
import s from './requests.module.css'

/** The client's rules as text, ready to paste into the prompt for an image. */
export default function CopyRules({ text }: { text: string }) {
  const [said, setSaid] = useState('')
  return <p className={s.sm}><button type="button" className={s.link} onClick={() => navigator.clipboard.writeText(text).then(() => setSaid('Copied'), () => setSaid('Couldn’t copy'))}>Copy for the image prompt</button> <span role="status">{said}</span></p>
}
