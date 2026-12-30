// Client sign-ins. Server only.
//
// A client is a Supabase Auth user with app_metadata.client_brand_ids. They
// have no row in profiles, so they never show up in the team's lists, and the
// database refuses their token (migration 20261230b). Everything a client sees
// is read here on the server with the service role, for their brands only.

import { cache } from 'react'
import { isUuid } from '@/lib/brand-docs'
import { getCachedUser } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'

interface AuthUser { id: string; email?: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> }
export interface ClientUser { id: string; name: string; email: string; brandIds: string[] }

export const isClient = (u: AuthUser) => !!u.app_metadata && 'client_brand_ids' in u.app_metadata
const toClient = (u: AuthUser): ClientUser | null => {
  if (!isClient(u) || !u.email) return null
  const ids = u.app_metadata!.client_brand_ids
  return { id: u.id, email: u.email, name: String(u.user_metadata?.full_name ?? '').trim().slice(0, 120) || u.email, brandIds: Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string' && isUuid(x)) : [] }
}

/** The signed-in client, else null. Read from the auth server each time, so removing someone works at once. */
export const clientUser = cache(async (): Promise<ClientUser | null> => {
  const user = await getCachedUser()
  return user ? toClient(user) : null
})

/** Everyone who can sign in as a client. */
export async function listClients(): Promise<ClientUser[]> {
  const db = createServiceClient(), out: ClientUser[] = []
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(error.message)
    out.push(...data.users.map(toClient).filter((c): c is ClientUser => !!c))
    if (data.users.length < 1000) return out
  }
}

/** False until the migration that shuts client accounts out of the database has run. */
export async function clientsAreWalledOff(): Promise<boolean> {
  const { data, error } = await createServiceClient().rpc('client_accounts_blocked')
  return !error && data === true
}
