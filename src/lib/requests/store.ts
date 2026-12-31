// Reading a client's own store, so nobody retypes products. Server only.
// Works for Shopify stores, which publish /products.json. Any other site
// answers "not found" and the strategist adds products by hand.

import * as cheerio from 'cheerio'
import { safeToFetch } from '@/lib/product-thumbs'

export interface StoreProduct { name: string; url: string; price: string | null; photos: string[]; features: string[] }

/** Follows redirects by hand so every hop is checked, not just the address someone typed. */
async function getJson(start: string): Promise<unknown> {
  let next = start
  for (let hop = 0; hop < 4; hop++) {
    const u = safeToFetch(next)
    if (!u) return null
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PrometheusCRM/1.0; +internal)' }, redirect: 'manual', signal: AbortSignal.timeout(12_000) })
    const to = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null
    if (to) { next = new URL(to, u).toString(); continue }
    return r.ok ? await r.json().catch(() => null) : null
  }
  return null
}

/** Bullet points from the store's own description. Store text can be wrong, so a person writes the benefit and checks them. */
function bullets(html: unknown): string[] {
  if (typeof html !== 'string') return []
  const $ = cheerio.load(html)
  return $('li').toArray().map(el => $(el).text().replace(/\s+/g, ' ').trim()).filter(t => t.length >= 8 && t.length <= 160).slice(0, 5)
}

export async function readStore(website: string): Promise<StoreProduct[] | null> {
  let origin: string
  try { origin = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).origin } catch { return null }
  try {
    const data = await getJson(`${origin}/products.json?limit=250`) as { products?: Record<string, unknown>[] } | null
    if (!Array.isArray(data?.products)) return null
    return data.products.map(p => {
      const images = (Array.isArray(p.images) ? p.images : []) as { src?: string }[]
      // One price per size or color. When they differ, say so instead of picking one.
      const prices = ((Array.isArray(p.variants) ? p.variants : []) as { price?: unknown }[]).map(v => String(v.price ?? '')).filter(v => Number(v) > 0).sort((a, b) => Number(a) - Number(b))
      const low = prices[0], high = prices.at(-1)
      return {
        name: String(p.title ?? '').slice(0, 200), url: `${origin}/products/${encodeURIComponent(String(p.handle ?? ''))}`,
        price: low && high ? (Number(low) === Number(high) ? low : `${low} to ${high}`) : null,
        photos: images.map(i => i.src).filter((s): s is string => typeof s === 'string' && s.startsWith('https://')).slice(0, 8),
        features: bullets(p.body_html),
      }
    }).filter(p => p.name)
  } catch { return null }
}
