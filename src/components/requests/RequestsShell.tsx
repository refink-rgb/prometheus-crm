import Link from 'next/link'
import { signOut } from '@/lib/actions'
import BrandMark from '@/components/BrandMark'
import NotificationBell from '@/components/NotificationBell'
import ThemeToggle from '@/components/ThemeToggle'
import { ToastProvider } from '@/components/Toast'
import { ConfirmDialogHost } from '@/components/ConfirmDialog'

/** What a strategist sees around Requests: no sidebar, because they have no other pages. */
export default function RequestsShell({ email, children }: { email: string | null; children: React.ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmDialogHost>
        <header style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '10px 24px', borderBottom: '1px solid var(--border)', background: 'var(--surface)', flexWrap: 'wrap' }}>
          <Link href="/requests" aria-label="Prometheus Requests" style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, color: 'var(--text-primary)', textDecoration: 'none' }}><BrandMark size={24} /> Prometheus</Link>
          <nav style={{ display: 'flex', gap: 16, flex: 1 }}>
            <Link href="/requests" style={{ color: 'var(--text-primary)' }}>Requests</Link>
            <Link href="/requests/brands" style={{ color: 'var(--text-primary)' }}>Brands</Link>
          </nav>
          <NotificationBell />
          <ThemeToggle />
          <form action={signOut} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{email}</span>
            <button type="submit" className="btn-secondary">Sign out</button>
          </form>
        </header>
        {children}
      </ConfirmDialogHost>
    </ToastProvider>
  )
}
