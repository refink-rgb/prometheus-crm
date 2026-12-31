// Who may do what in Requests. Server only.
//
//   strategist  profiles.is_strategist. Sees Requests and nothing else in the CRM.
//   maker       profiles.can_edit, the whole CRM. Writes briefs, uploads ads.
//
//   client lead  picked per request. Checks the ads before the strategist.
//   client       not here: their own sign-in and pages (client-access.ts).
//
// Everyone here can ask for ads. The strategist's check belongs to someone with
// the strategist flag, or the person whose request it is. The two checks are
// always two people, and neither is the maker. The client gives the final yes.

import { cache } from 'react'
import { createClient, getCachedUser } from '@/lib/supabase/server'
import { getCachedProfiles } from '@/lib/profiles'
import { profileName } from '@/lib/types'

export interface RequestUser { id: string; name: string; email: string; isStrategist: boolean; isMaker: boolean }

/** Emails with the strategist flag. Its own query, and an error means "nobody":
 *  the column doesn't exist until the migration runs, and adding it to
 *  getCachedProfiles would lock everyone out of the CRM until then. */
const strategistIds = cache(async (): Promise<Set<string>> => {
  const supabase = await createClient()
  const { data, error } = await supabase.from('profiles').select('id').eq('is_strategist', true)
  if (error) return new Set()
  return new Set((data ?? []).map(r => r.id as string))
})

/** The signed-in person if they may use Requests, else null. */
export const requestUser = cache(async (): Promise<RequestUser | null> => {
  const user = await getCachedUser()
  const email = user?.email?.toLowerCase()
  if (!email) return null
  const [profiles, strategists] = await Promise.all([getCachedProfiles(), strategistIds()])
  const me = profiles.find(p => p.email.toLowerCase() === email)
  if (!me) return null
  const isStrategist = strategists.has(me.id)
  if (!isStrategist && !me.can_edit) return null
  return { id: me.id, name: profileName(me), email, isStrategist, isMaker: me.can_edit }
})

export const canReview = (u: RequestUser, request: { strategist_id: string | null }) =>
  u.isStrategist || (!!request.strategist_id && request.strategist_id === u.id)

/** The strategist's look at the ads: never the person who did the first check. */
export const canReviewAds = (u: RequestUser, request: { strategist_id: string | null; lead_id: string | null }) =>
  canReview(u, request) && request.lead_id !== u.id

/** People who can be picked, for the names on a request. */
export async function requestPeople() {
  const [profiles, strategists] = await Promise.all([getCachedProfiles(), strategistIds()])
  const all = profiles.filter(p => p.can_edit || strategists.has(p.id)).map(p => ({ id: p.id, name: profileName(p), maker: p.can_edit }))
  return { names: Object.fromEntries(profiles.map(p => [p.id, profileName(p)])) as Record<string, string>, makers: all.filter(p => p.maker), all }
}
