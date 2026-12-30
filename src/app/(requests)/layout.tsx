import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/server'
import { canEdit } from '@/lib/permissions'
import { requestUser } from '@/lib/requests/access'
import { clientUser } from '@/lib/requests/client-access'
import AppShell from '@/components/AppShell'
import RequestsShell from '@/components/requests/RequestsShell'
import AccessRestricted from '@/components/AccessRestricted'

// Requests sits outside the (app) group on purpose. A strategist may open it
// without can_edit, and being its own group means going from here to any other
// page loads the (app) layout again, which turns them away.
//
// Every page and action under /requests also checks requestUser() itself: a
// layout is not re-run on every navigation, so it can't be the only check.
export default async function RequestsLayout({ children }: { children: React.ReactNode }) {
  const user = await getCachedUser()
  if (!user) redirect('/login')
  if (await clientUser()) redirect('/client')
  if (await canEdit(user.email)) return <AppShell>{children}</AppShell>
  if (await requestUser()) return <RequestsShell email={user.email ?? null}>{children}</RequestsShell>
  return <AccessRestricted email={user.email} />
}
