import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/server'
import { canEdit } from '@/lib/permissions'
import { requestUser } from '@/lib/requests/access'
import { clientUser } from '@/lib/requests/client-access'
import AppShell from '@/components/AppShell'
import AccessRestricted from '@/components/AccessRestricted'

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCachedUser()
  if (!user) redirect('/login')

  const isEditor = await canEdit(user.email)

  // RLS grants any authenticated user full read/write — canEdit() is the only
  // access boundary in the app. Accounts cannot be self-created: the login page
  // passes shouldCreateUser: false, so someone must be added in Supabase Auth
  // first. This check is what stops an account that exists but has not been
  // granted can_edit from seeing every brand, project and financial figure.
  if (!isEditor) {
    if (await clientUser()) redirect('/client')
    // A strategist's part of Prometheus is Requests, so take them there.
    if (await requestUser()) redirect('/requests')
    return <AccessRestricted email={user.email} />
  }

  return <AppShell>{children}</AppShell>
}
