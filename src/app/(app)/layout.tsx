import { redirect } from 'next/navigation'
import { createClient, getCachedUser } from '@/lib/supabase/server'
import { canEdit, canUse2, canViewCapacity, canViewDashboard, canViewLeaderboard, canViewMomentCodes } from '@/lib/permissions'
import { getCachedProfiles } from '@/lib/profiles'
import { computeCapacity, type CapacityProject } from '@/lib/capacity'
import { signOut } from '@/lib/actions'
import Sidebar from '@/components/Sidebar'
import { ToastProvider } from '@/components/Toast'
import { ConfirmDialogHost } from '@/components/ConfirmDialog'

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
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8, color: 'var(--text-primary)' }}>
            Access restricted
          </h1>
          <p style={{ color: 'var(--text-secondary)', marginBottom: 20, lineHeight: 1.6 }}>
            <strong style={{ color: 'var(--text-primary)' }}>{user.email}</strong> isn&apos;t authorized to
            access Prometheus. Ask an admin to add you.
          </p>
          <form action={signOut}>
            <button type="submit" className="btn-secondary">Sign out</button>
          </form>
        </div>
      </div>
    )
  }

  // Sidebar capacity counters are for capacity reviewers only; skip the extra projects
  // query entirely for everyone else.
  const showCapacity = canViewCapacity(user.email)
  const supabase = await createClient()
  const [profiles, capacityRes] = await Promise.all([
    getCachedProfiles(),
    showCapacity
      ? supabase
          .from('projects')
          .select('lp_editor_id, creative_editor_id, lp_stage, creatives_stage, is_complete')
          .eq('is_complete', false)
      : Promise.resolve({ data: null }),
  ])
  const capacity = showCapacity
    ? computeCapacity(profiles, (capacityRes.data ?? []) as CapacityProject[])
    : null
  const myProfile = profiles.find(p => p.email === user.email?.toLowerCase()) ?? null
  const showSatisfaction = canViewDashboard(user.email, myProfile)

  return (
    <ToastProvider>
      <ConfirmDialogHost>
        <div style={{ minHeight: '100vh' }}>
          <Sidebar email={user.email ?? null} capacity={capacity} showCodes={canViewMomentCodes(user.email)} showSatisfaction={showSatisfaction} show2={canUse2(user.email)} showLeaderboard={canViewLeaderboard(user.email)} />
          {/* Follows the sidebar. The variable is set by Sidebar (a client
              component); the fallback is what renders before its effect runs and on
              any page where the sidebar is absent. */}
          <div className="app-main" style={{ marginLeft: 'var(--sidebar-w, 220px)', minHeight: '100vh', transition: 'margin-left 0.15s' }}>
            {children}
          </div>
        </div>
      </ConfirmDialogHost>
    </ToastProvider>
  )
}
