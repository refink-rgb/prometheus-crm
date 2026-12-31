import { signOut } from '@/lib/actions'

/** Shown to an account that exists but has no access to this part of Prometheus. */
export default function AccessRestricted({ email }: { email: string | null | undefined }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div className="card" style={{ maxWidth: 420, textAlign: 'center' }}>
        <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8, color: 'var(--text-primary)' }}>
          Access restricted
        </h1>
        <p style={{ color: 'var(--text-secondary)', marginBottom: 20, lineHeight: 1.6 }}>
          <strong style={{ color: 'var(--text-primary)' }}>{email}</strong> isn&apos;t authorized to
          access Prometheus. Ask an admin to add you.
        </p>
        <form action={signOut}>
          <button type="submit" className="btn-secondary">Sign out</button>
        </form>
      </div>
    </div>
  )
}
