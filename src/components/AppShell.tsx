import { redirect } from 'next/navigation'
import { createClient, getCachedUser } from '@/lib/supabase/server'
import { canUse2, canViewCapacity, canViewDashboard, canViewLeaderboard, canViewMomentCodes } from '@/lib/permissions'
import { getCachedProfiles } from '@/lib/profiles'
import { computeCapacity, type CapacityProject } from '@/lib/capacity'
import Sidebar from '@/components/Sidebar'
import { ToastProvider } from '@/components/Toast'
import { ConfirmDialogHost } from '@/components/ConfirmDialog'

/** The sidebar and everything around a page, for people with can_edit. The
 *  layout that uses it has already checked that. */
export default async function AppShell({ children }: { children: React.ReactNode }) {
  const user = await getCachedUser()
  if (!user) redirect('/login')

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
