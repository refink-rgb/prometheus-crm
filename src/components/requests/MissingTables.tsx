import { REQUESTS_MIGRATION } from '@/lib/requests/model'

export default function MissingTables() {
  return <div className="card"><b>Requests needs its database tables first</b><p>Run <code>supabase/migrations/{REQUESTS_MIGRATION}</code> in the Supabase SQL editor, then reload this page.</p></div>
}
