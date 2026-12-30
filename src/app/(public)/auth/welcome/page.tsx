import Welcome from '@/components/requests/Welcome'

export const metadata = { title: 'Choose your password', robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

/** Where a client's one-time link lands. The code is after the #, so it never reaches a server log. */
export default function WelcomePage() {
  return <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, background: 'var(--background)' }}><Welcome /></main>
}
