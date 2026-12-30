import { CLIENT_STEPS } from '@/lib/requests/client'
import s from './requests.module.css'

/** Where a job is, in the client's words. */
export default function ClientTrack({ step }: { step: number }) {
  return <ol className={s.track} aria-label="Progress">{CLIENT_STEPS.map((t, i) => <li key={t} data-on={i < step || step === 4} aria-current={i === step ? 'step' : undefined}>{t}</li>)}</ol>
}
