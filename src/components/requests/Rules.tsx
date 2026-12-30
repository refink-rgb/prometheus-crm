import { rulesForPrompt } from '@/lib/brands/rule-reading'
import type { PastNote, Rule } from '@/lib/requests/rules'
import CopyRules from './CopyRules'
import s from './requests.module.css'

/** The client's rules, strictest first, with their own words from past jobs. */
export default function Rules({ rules, past }: { rules: Rule[]; past: PastNote[] }) {
  return (
    <section className={`card ${s.col}`} aria-label="Client rules">
      <h3>Client rules</h3>
      {rules.length > 0 && <CopyRules text={rulesForPrompt(rules)} />}
      {!rules.length && !past.length && <p className={s.mu}>None written down for this client yet.</p>}
      {rules.map(r => <div key={r.id} className={s.cm}>
        <b>{r.rule}</b>
        {r.quote && <p className={`${s.mu} ${s.sm}`}>“{r.quote}”{r.from && ` ${r.from}`}</p>}
        {r.times > 1 && <p className={`${s.sm} ${s.bad}`}>Said {r.times} times</p>}
      </div>)}
      {past.length > 0 && <><h4>What they asked for on past ads</h4>{past.map(p => <div key={p.id} className={s.cm}><p className={s.pre}>{p.body}</p><p className={`${s.mu} ${s.sm}`}>{p.from}</p></div>)}</>}
    </section>
  )
}
