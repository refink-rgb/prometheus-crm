'use server'
// The team gives a client a sign-in, or takes it away. Nothing is emailed: the
// team gets a link and sends it, so nothing reaches a client by accident.

import { revalidatePath } from 'next/cache'
import { isUuid } from '@/lib/brand-docs'
import { createServiceClient } from '@/lib/supabase/service'
import { requestUser } from './access'
import { clientsAreWalledOff, listClients } from './client-access'

type Fail = { ok: false; error: string }
const no = (error: string): Fail => ({ ok: false, error })
const refresh = () => revalidatePath('/requests', 'layout')

/** Makes the sign-in if it's new, and returns the path of a one-time page where they choose a password. */
export async function inviteClient(brandId: string, who: string, address: string): Promise<{ ok: true; path: string } | Fail> {
  if (!(await requestUser())) return no('You don’t have access to do that.')
  const name = typeof who === 'string' ? who.trim().slice(0, 120) : '', email = typeof address === 'string' ? address.trim().toLowerCase() : ''
  if (!isUuid(brandId)) return no('That brand no longer exists.')
  if (!name) return no('Add their name.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return no('That doesn’t look like an email address.')
  if (!(await clientsAreWalledOff())) return no('Client sign-ins aren’t switched on yet. Run supabase/migrations/20261230b_client_accounts.sql first.')
  const db = createServiceClient()
  const { data: brand } = await db.from('brands').select('id').eq('id', brandId).maybeSingle()
  if (!brand) return no('That brand no longer exists.')
  const known = (await listClients()).find(c => c.email.toLowerCase() === email)
  if (!known) {
    const { data, error } = await db.auth.admin.createUser({ email, email_confirm: true, user_metadata: { full_name: name }, app_metadata: { client_brand_ids: [brandId] } })
    if (error || !data.user) {
      console.error('[requests] client sign-in:', error?.message)
      return no(error?.code === 'email_exists' ? 'That email already has a team sign-in, so it can’t be a client’s.' : 'Could not make the sign-in. Try again.')
    }
    // A trigger gives every new account a team profile. A client must not have one.
    const { error: left } = await db.from('profiles').delete().eq('id', data.user.id)
    if (left) console.error('[requests] client profile not removed:', left.message)
  } else if (!known.brandIds.includes(brandId)) {
    const { error } = await db.auth.admin.updateUserById(known.id, { app_metadata: { client_brand_ids: [...known.brandIds, brandId] } })
    if (error) return no('Could not add this brand to their sign-in. Try again.')
  }
  const { data: link, error } = await db.auth.admin.generateLink({ type: 'recovery', email })
  refresh()
  if (error || !link.properties?.hashed_token) return no('Their sign-in is ready, but the link wasn’t made. Try “New link”.')
  return { ok: true, path: `/auth/welcome#${link.properties.hashed_token}` }
}

export async function removeClient(brandId: string, userId: string): Promise<{ ok: true } | Fail> {
  if (!(await requestUser())) return no('You don’t have access to do that.')
  const who = (await listClients()).find(c => c.id === userId)
  if (!who || !who.brandIds.includes(brandId)) return no('They can’t sign in for this brand any more.')
  const left = who.brandIds.filter(b => b !== brandId), admin = createServiceClient().auth.admin
  const { error } = left.length ? await admin.updateUserById(userId, { app_metadata: { client_brand_ids: left } }) : await admin.deleteUser(userId)
  if (error) return no('Not removed. Try again.')
  refresh()
  return { ok: true }
}
