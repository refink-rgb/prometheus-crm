// The reference-ad library: one public JSON index, read once per warm instance.
// Server only. Why it is cached is told in /api/creative/inspiration.

const INDEX_URL =
  'https://mhizyjlvqrhwzjqywiwz.supabase.co/storage/v1/object/public/ad-inspiration/_library/index.json'
const TTL_MS = 10 * 60_000

export interface AdRecord {
  id: string
  public_url?: string
  file_name?: string
  brand?: string
  industry?: string
  ad_archetype?: string
  layout_style?: string
  color_mood?: string
  mood?: string
  composition?: string
  setting?: string
  offer_type?: string
  has_person?: boolean
  has_text_overlay?: boolean
  text_overlay?: string
  text_overlay_purpose?: string
  tags?: string[]
  description?: string
  transferable_concept?: string
  why_it_works?: string
  color_palette?: string[]
}

let cache: { at: number; ads: AdRecord[] } | null = null
let inFlight: Promise<AdRecord[]> | null = null

export async function library(): Promise<AdRecord[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.ads
  // One fetch even when ten requests land on a cold instance together.
  if (!inFlight) {
    inFlight = (async () => {
      const res = await fetch(INDEX_URL, { cache: 'no-store' })
      if (!res.ok) throw new Error(`library index: HTTP ${res.status}`)
      const all = (await res.json()) as AdRecord[]
      // Only records whose image is actually hosted: the rest cannot be shown.
      const ads = all.filter(a => a && a.id && a.public_url)
      cache = { at: Date.now(), ads }
      return ads
    })().finally(() => { inFlight = null })
  }
  return inFlight
}

export const lower = (v: unknown): string => (typeof v === 'string' ? v.toLowerCase() : '')
/** "Magic Mind", "Magic_Mind" and "magicmind" are the same brand. */
export const sameName = (v: unknown): string => lower(v).normalize('NFKD').replace(/[^a-z0-9]/g, '')
