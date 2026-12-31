// The brand's own ads, for the Inspiration step. Server only.
// Best first: the image ads Meta says had the most spend. When Meta can't be
// read (no ad account on the brand, or the token has expired) it falls back to
// the images the client approved in Prometheus, and says so.

import type { SupabaseClient } from '@supabase/supabase-js'
import { metaGet } from '@/lib/meta/graph'
import { driveThumb } from '@/lib/drive-thumb'

export interface OwnAd { id: string; image: string; label: string; detail: string }
export interface OwnAds { ads: OwnAd[]; by: 'spend' | 'approved'; note: string }

interface Creative { image_url?: string; thumbnail_url?: string; video_id?: string; object_type?: string; asset_feed_spec?: { videos?: unknown[] } }
const CREATIVE = 'creative.thumbnail_width(1080).thumbnail_height(1080){image_url,thumbnail_url,video_id,object_type,asset_feed_spec{videos}}'
const SHOWN = 20

const inTime = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, fail) => setTimeout(() => fail(new Error('Meta took too long.')), 15_000))])
/** The still picture of an image ad. Videos have none: this form is for images. */
export function pictureOf(c: Creative | undefined): string | null {
  if (!c || c.video_id || c.object_type === 'VIDEO' || c.asset_feed_spec?.videos?.length) return null
  return c.image_url ?? c.thumbnail_url ?? null
}

async function bySpend(account: string): Promise<OwnAd[]> {
  const { data = [] } = await inTime(metaGet<{ data?: { ad_id: string; ad_name?: string; spend?: string }[] }>(`${account}/insights`, {
    level: 'ad', date_preset: 'last_90d', fields: 'ad_id,ad_name,spend', sort: ['spend_descending'], limit: '50',
  }))
  const spent = data.filter(d => Number(d.spend) > 0)
  if (!spent.length) return []
  const found = await inTime(metaGet<Record<string, { creative?: Creative }>>('', { ids: spent.map(d => d.ad_id).join(','), fields: CREATIVE }))
  const seen = new Set<string>()
  return spent.flatMap(d => {
    const image = pictureOf(found[d.ad_id]?.creative)
    // One picture often runs as several ads. The one with the most spend stands for all of them.
    const same = image?.split('?')[0]
    if (!image || !same || seen.has(same)) return []
    seen.add(same)
    return [{ id: `meta-${d.ad_id}`, image, label: d.ad_name ?? 'Ad', detail: '' }]
  }).slice(0, SHOWN).map((ad, i) => ({ ...ad, detail: `Number ${i + 1} by spend` }))
}

async function byApproval(db: SupabaseClient, brandId: string): Promise<OwnAd[]> {
  const { data, error } = await db.from('creative_assets')
    .select('id, drive_file_id, published_url, created_at, projects!inner(name, brand_id)')
    .eq('projects.brand_id', brandId).eq('status', 'approved').eq('media_type', 'image').not('is_hidden', 'is', true)
    .order('created_at', { ascending: false }).order('id').limit(SHOWN * 2)
  if (error) throw new Error(error.message)
  return (data ?? []).flatMap(a => {
    const image = (a.published_url as string | null) ?? (a.drive_file_id ? driveThumb(a.drive_file_id as string, 2048) : null)
    const project = a.projects as unknown as { name: string }
    return image ? [{ id: `asset-${a.id}`, image, label: project.name, detail: new Date(a.created_at as string).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) }] : []
  })
}

export async function readOwnAds(db: SupabaseClient, brandId: string): Promise<OwnAds> {
  const { data } = await db.from('brands').select('meta_ad_account_id').eq('id', brandId).maybeSingle()
  const account = data?.meta_ad_account_id as string | null | undefined
  let why = 'This brand has no Meta ad account in Prometheus, so we can’t sort by spend.'
  if (account) {
    try {
      const ads = await bySpend(account)
      if (ads.length) return { ads, by: 'spend', note: '' }
      why = 'Meta shows no image ads with spend in the last 90 days.'
    } catch (e) {
      console.error('[requests] own ads from Meta:', e instanceof Error ? e.message : e)
      why = 'We can’t read this brand’s ad spend from Meta right now.'
    }
  }
  return { ads: await byApproval(db, brandId), by: 'approved', note: why }
}

/** Meta's picture links stop working after a while, so a picked ad gets its own copy. */
export async function readMetaPicture(account: string, adId: string): Promise<{ bytes: ArrayBuffer; type: string } | null> {
  const ad = await inTime(metaGet<{ account_id?: string; creative?: Creative }>(adId, { fields: `account_id,${CREATIVE}` }))
  const image = `act_${ad.account_id}` === account ? pictureOf(ad.creative) : null
  if (!image) return null
  const r = await fetch(image, { signal: AbortSignal.timeout(15_000) })
  return r.ok ? { bytes: await r.arrayBuffer(), type: (r.headers.get('content-type') ?? '').split(';')[0] } : null
}
