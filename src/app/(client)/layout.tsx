import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/server'
import { requestUser } from '@/lib/requests/access'
import { clientUser } from '@/lib/requests/client-access'
import RequestsShell from '@/components/requests/RequestsShell'
import AccessRestricted from '@/components/AccessRestricted'

// The client's part of Prometheus. The team can open a client's page to see
// what they see. Each page checks who is asking again: a layout is not re-run
// on every navigation, so it can't be the only check.
export default async function ClientLayout({ children }: { children: React.ReactNode }) {
  const user = await getCachedUser()
  if (!user) redirect('/login')
  if (await clientUser()) return <RequestsShell email={user.email ?? null} client>{children}</RequestsShell>
  if (await requestUser()) return <RequestsShell email={user.email ?? null}>{children}</RequestsShell>
  return <AccessRestricted email={user.email} />
}
