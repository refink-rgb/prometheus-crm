// What the client may see of a request. Server only.
//
// Read with the service role, so only what `clientView` and `clientJobs` pick
// out leaves here: never our checks, our comments, internal dates or anyone's
// name. Our replies to the client's own comments do, without who wrote them. Callers must have checked that the request is one of the client's.

import { approvedRound, roundBefore, STATUSES, type AdFile, type Pin, type Size, type Status, type Version } from './model'
import type { RequestDetail, RequestRow } from './server'

export interface ClientNote { code: { n: number; version: Version }; body: string; pin: Pin | null; reply: string | null }
export interface ClientAd { roundId: string; n: number; version: Version; files: AdFile[]; asked: ClientNote[]; rejected: boolean }
export interface ClientView {
  brand: string; title: string; status: Status; sizes: Size[]; ads: ClientAd[]; approvedBy: string | null; round: number
}

export function clientView({ request, ads, comments }: RequestDetail): ClientView {
  const show = request.status === 'client_review' || request.status === 'done'
  return {
    brand: request.brand.name, title: request.title, status: request.status, sizes: request.sizes, approvedBy: request.client_approved_by, round: request.current_round,
    ads: !show ? [] : ads.flatMap(ad => {
      const r = approvedRound(ad)
      if (!r) return []
      const back = roundBefore({ ...ad, rounds: ad.rounds.filter(x => x.client) }, r.round)
      const asked = back ? comments.filter(c => c.from_client && c.round_id === back.id) : []
      return [{ roundId: r.id, n: ad.n, version: ad.version, files: r.files, asked: asked.map(c => ({ code: { n: ad.n, version: ad.version }, body: c.body, pin: c.pin, reply: c.reply })), rejected: back?.client === 'reject' }]
    }),
  }
}

/** A job as five steps the client understands. */
export const CLIENT_STEPS = ['Planning the ads', 'Making the ads', 'Checking them', 'Your review', 'Approved'] as const
export const clientStep = (s: Status): number =>
  s === 'draft' || s === 'brief' || s === 'brief_review' ? 0 : s === 'making' ? 1 : s === 'lead_review' || s === 'ads_review' ? 2 : s === 'client_review' ? 3 : 4
export const clientJobs = (rows: RequestRow[]) => rows.filter(r => r.status !== 'draft')
  .map(r => ({ id: r.id, brand: r.brand.name, title: r.title, ads: r.ad_count ?? 0, step: clientStep(r.status), yours: STATUSES[r.status].turn === 'client' }))
