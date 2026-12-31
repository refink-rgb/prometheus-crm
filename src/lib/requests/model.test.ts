// Run: node --import jiti/register --test src/lib/requests/model.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  adFileName, adFromFileName, checksDone, productPhotos, CHECK_QUESTIONS, conceptPlan, describeAds, totalAds, EMPTY_ANSWERS, filePrefix, inStore, money, numberPins, readAnswers, readChecks,
  requestMissing, reviewMissing, roundReady, sizeOf, approvedRound, toAnswer, toAnswerInBrief, toReview, type Concept, type Ad, type Answers, type Comment, type Product, type Round,
} from './model'
import type { AdRecord } from '@/lib/creative/library'
import { readSuggestions, shortlist, takeTurns } from './suggest'
import { brandReadiness, mustHave } from './readiness'

test('concepts, versions and the total follow each other', () => {
  assert.equal(conceptPlan(20, 2).length, 10)
  assert.ok(conceptPlan(20, 2).every(c => c.versions.length === 2))
  assert.deepEqual(conceptPlan(5, 3), [{ n: 1, versions: ['A', 'B', 'C'] }, { n: 2, versions: ['A', 'B'] }])
  for (let v = 1; v <= 5; v++) for (let ads = 1; ads <= 100; ads++) assert.equal(conceptPlan(ads, v).reduce((n, c) => n + c.versions.length, 0), ads)
  assert.equal(totalAds(4, 3), 12)
  assert.equal(totalAds(40, 3), 99, 'never more than one request can hold')
  assert.equal(describeAds(20, 2, 2), '20 ads: 10 concepts, each in 2 versions. 40 files in 2 sizes.')
  assert.equal(describeAds(7, 3, 1), '7 ads: 2 concepts in 3 versions and 1 in 1 version. 7 files in 1 size.')
  assert.equal(describeAds(1, 2, 1), '1 ad: 1 concept in 1 version. 1 file in 1 size.')
  assert.equal(readAnswers({ ads: 9, versions: 3 }).versions, 3)
  for (const bad of [undefined, null, 0, 6, 1.5, 'x']) assert.equal(readAnswers({ versions: bad }).versions, 2)
})

test('9:16 files end in _vertical and 4:5 files have no ending', () => {
  assert.equal(adFileName('Harbor_Mug', 4, 'A', '4:5'), 'Harbor_Mug_04A')
  assert.equal(adFileName('Harbor_Mug', 4, 'A', '9:16'), 'Harbor_Mug_04A_vertical')
  assert.equal(filePrefix('Harbor', 'The Keepsake® Mug'), 'Harbor_KeepsakeMug')
  assert.equal(filePrefix('Çelik & Co', '日本'), 'CelikCo')
})

test('every name we hand out is read back to the same ad', () => {
  for (const size of ['4:5', '9:16', '1:1', '16:9'] as const) for (const v of ['A', 'B', 'C', 'D', 'E'] as const) {
    assert.deepEqual(adFromFileName(`${adFileName('Flav_V2A', 12, v, size)}.png`), { n: 12, version: v })
  }
  assert.deepEqual(adFromFileName('4b.jpg'), { n: 4, version: 'B' })
  assert.equal(adFromFileName('final.jpg'), null)
  assert.equal(adFromFileName('Brand_00A.jpg'), null)
})

test('the size comes from the shape of the picture', () => {
  assert.equal(sizeOf(1080, 1350), '4:5')
  assert.equal(sizeOf(1080, 1920), '9:16')
  assert.equal(sizeOf(1856, 2304), '4:5')
  assert.equal(sizeOf(1000, 1100), null)
})

const product: Product = { id: 'p', name: 'Shoe', url: null, price: null, photos: ['https://x.test/a.jpg'], points: [{ feature: 'Leather', benefit: 'Lasts' }] }
const ctx = { gaps: [], products: [product], options: [{ id: 'a', kind: 'audience' as const, name: 'A', body: '' }, { id: 't', kind: 'tone' as const, name: 'T', body: '' }, { id: 'g', kind: 'angle' as const, name: 'G', body: '' }] }
const full: Answers = { ...EMPTY_ANSWERS, audienceId: 'a', toneId: 't', angleId: 'g', productIds: ['p'], ads: 20, due: '2027-01-05', pageType: 'custom', landing: 'https://x.test', offerMode: 'none', showPrice: 'no', ideas: [{ desc: 'One shoe', link: '', image: '' }], confirmed: true }

test('a finished form has nothing missing; each hole is named on its step', () => {
  assert.deepEqual(requestMissing(full, ctx), [])
  const steps = (a: Partial<Answers>, c = ctx) => requestMissing({ ...full, ...a }, c).map(m => m.step)
  assert.deepEqual(steps({ audienceId: 't' }), [1], 'a tone is not an audience')
  assert.deepEqual(steps({ angleId: 'gone' }), [1])
  assert.deepEqual(steps({ productIds: ['gone'] }), [2])
  assert.deepEqual(steps({}, { ...ctx, products: [{ ...product, photos: [], points: [{ feature: 'Leather', benefit: '' }] }] }), [2, 2])
  assert.deepEqual(steps({ offerMode: 'offer' }), [4])
  assert.deepEqual(steps({ showPrice: 'yes' }), [2], 'a price in the ads needs the price')
  assert.deepEqual(steps({ landing: 'javascript:alert(1)' }), [3])
  assert.deepEqual(steps({ pageType: '' }), [3])
  assert.deepEqual(steps({ ideas: [...full.ideas, { desc: '', link: '', image: '' }] }), [], 'an empty idea is ignored')
  assert.deepEqual(steps({ ideas: [...full.ideas, { desc: '', link: 'https://x.test', image: '' }] }), [5])
  assert.deepEqual(steps({ ideas: [{ desc: ' ', link: '', image: '' }] }), [5])
})

test('prices read well, and a product is found in the store by page or name', () => {
  assert.deepEqual(['32.00', '30.00 to 45.00', '1,200', '$32', '32 EUR', 'From 32'].map(money), ['$32.00', '$30.00 to $45.00', '$1,200', '$32', '32 EUR', 'From 32'])
  const store = [{ name: 'Shoe', url: 'https://x.test/1' }, { name: 'Boot', url: 'https://x.test/2' }]
  assert.equal(inStore({ name: 'Renamed', url: 'https://x.test/2' }, store)?.name, 'Boot')
  assert.equal(inStore({ name: ' shoe', url: null }, store)?.name, 'Shoe')
  assert.equal(inStore({ name: 'Hat', url: null }, store), undefined)
})

test('nothing starts while a brand item is missing', () => {
  const c = { ...ctx, gaps: [{ key: 'logo', label: 'Logo', file: 'logo' }] }
  assert.deepEqual(requestMissing(full, c), [{ step: 0, text: 'Add the logo. We can’t start without it' }])
})

test('answers from the browser are cleaned', () => {
  const a = readAnswers({ ads: 5000, sizes: ['9:16', 'x', '4:5'], picks: [{ id: '1', image: 'javascript:1' }, null, { id: '2', image: 'https://x.test/2.jpg' }], ideas: 'no', confirmed: 'yes' })
  assert.equal(a.ads, null)
  assert.deepEqual(a.sizes, ['4:5', '9:16'])
  assert.deepEqual(a.picks.map(p => [p.id, p.from]), [['2', 'library']])
  assert.equal(readAnswers({ picks: [{ id: '3', image: 'https://x.test/3.jpg', from: 'own' }] }).picks[0].from, 'own')
  assert.deepEqual([a.ideas, a.confirmed], [[], false])
  assert.deepEqual(readAnswers(null), EMPTY_ANSWERS)
  assert.deepEqual(readAnswers({ sizes: [] }).sizes, [], 'unticking every size sticks')
})

test('an ad is ready when every size is in and every check is answered', () => {
  const yes = CHECK_QUESTIONS.map(q => ({ q, pass: true, note: '' }))
  const files = [{ size: '4:5' as const, path: '', url: '' }]
  assert.ok(checksDone(readChecks(yes)))
  assert.ok(!checksDone(readChecks(yes.slice(1))))
  assert.ok(!checksDone(readChecks([{ ...yes[0], pass: false }, ...yes.slice(1)])), 'a no has to say what is wrong')
  const r = { id: '', round: 1, checks: readChecks(yes), lead: null, review: null, reviewed_at: null, client: null, files }
  assert.ok(roundReady(r, ['4:5']))
  assert.ok(!roundReady(r, ['4:5', '9:16']))
})

test('a review needs a mark on everything and a comment on every change', () => {
  assert.deepEqual(reviewMissing([{ label: 'ad 01A', review: 'ok', commented: false }, { label: 'ad 01B', review: 'fix', commented: false }, { label: 'ad 02A', review: null, commented: true }]), ['Say what to change in ad 01B', 'Mark ad 02A'])
})

test('a logo-only DNA row does not make a brand ready', () => {
  const r = brandReadiness({ docKinds: ['guidelines', 'other'], linkKinds: ['product_images'], guidelineText: null, dna: { logo_url: 'https://x.test/l.png', primary_font: 'Pilat' }, activeRules: 0 })
  assert.equal(r.ready, false)
  assert.deepEqual(r.missing.map(i => i.key), ['dna', 'fonts', 'rules'])
  assert.deepEqual(mustHave(r).map(g => g.key), ['dna'])
  assert.ok(brandReadiness({ docKinds: ['guidelines', 'logo', 'product_images'], linkKinds: [], guidelineText: null, dna: { positioning: 'x' }, activeRules: 0 }).ready, 'fonts and rules are nice to have')
})

test('an ad is compared with photos of its own product, the one it was built from first', () => {
  const product = (name: string, photos: string[]) => ({ id: name, name, url: null, price: null, photos, points: [] })
  const mug = product('Mug', ['m1', 'm2', 'm3']), bowl = product('Bowl', ['b1'])
  assert.deepEqual(productPhotos('m2', [bowl, mug]), { name: 'Mug', urls: ['m2', 'm1', 'm3'] })
  assert.deepEqual(productPhotos('new', [mug]), { name: 'Mug', urls: ['new', 'm1', 'm2', 'm3'] })
  assert.deepEqual(productPhotos('new', [bowl, mug]), { name: '', urls: ['new'] })
  assert.deepEqual(productPhotos(null, [bowl, mug]), { name: '', urls: [] })
})

test('every ad passes both checks, and one the client sends back does so again', () => {
  const r = (round: number, x: Partial<Round> = {}): Round => ({ id: `r${round}`, round, checks: [], lead: null, review: null, reviewed_at: null, client: null, files: [], ...x })
  const ad = (id: string, ...rounds: Round[]): Ad => ({ id, concept_id: 'c', n: 1, version: 'A', rounds })
  const names = (list: { ad: Ad; r: Round }[]) => list.map(x => `${x.ad.id}${x.r.round}`)
  // The lead passed a in round 1 and sent b back. Only b returns to the lead, but the strategist has seen neither.
  const ads = [ad('a', r(1, { lead: 'ok' })), ad('b', r(1, { lead: 'fix' }), r(2, { lead: 'ok' }))]
  assert.deepEqual(names(toReview(ads, 'lead', 2, null)), ['b2'])
  assert.deepEqual(names(toReview(ads, 'strategist', 2, '2027-01-02T00:00:00Z')), ['a1', 'b2'])
  // Marked in this review: still listed. Approved in an earlier one: settled.
  const ok = (at: string, x: Partial<Round> = {}) => ({ lead: 'ok' as const, review: 'ok' as const, reviewed_at: at, ...x })
  const later = [ad('a', r(1, ok('2027-01-01T00:00:00Z'))), ad('b', r(1, ok('2027-01-01T00:00:00Z', { client: 'fix' })), r(2, ok('2027-01-03T00:00:00+00:00')))]
  assert.deepEqual(names(toReview(later, 'strategist', 2, '2027-01-02T00:00:00Z')), ['b2'])
  assert.equal(approvedRound(later[1])?.round, 2)
  assert.equal(approvedRound(ad('b', later[1].rounds[0], r(2))), null, 'the client sent it back')
  assert.equal(approvedRound(ad('b', r(1, ok('2027-01-01T00:00:00Z', { client: 'reject' })), r(2))), null, 'the client rejected it')
  // Whoever fixes it answers every comment on the last try, except what they wrote themselves.
  const said = (id: string, round_id: string, author_id: string | null, from_client = false) => ({ id, round_id, author_id, from_client }) as Comment
  const all = [said('lead', 'r1', 'lee'), said('client', 'r1', null, true), said('own', 'r1', 'mika'), said('now', 'r2', 'lee')]
  assert.deepEqual(toAnswer(ads[1], 2, all, 'mika').map(c => c.id), ['lead', 'client'])
  assert.deepEqual(toAnswer(ads[1], 1, all, 'mika'), [])
  const c = [{ id: 'x', concept_id: 'c1', author_id: 'sam' } as Comment]
  assert.equal(toAnswerInBrief({ id: 'c1', review: 'fix' } as Concept, c, 'mika').length, 1)
  assert.equal(toAnswerInBrief({ id: 'c1', review: 'ok' } as Concept, c, 'mika').length, 0, 'approved')
})

const ad = (id: string, brand: string, description: string, industry = 'other'): AdRecord => ({ id, brand, description, industry, public_url: `https://x.test/${id}.jpg` })
const ask = { brand: 'Harbor', audience: 'People who drink coffee slowly', angle: 'A gift that lasts', tone: '', theme: '', offer: '', products: ['Keepsake mug: ceramic'] }

test('library ads close to the request come first, with a few per brand at most', () => {
  const ads = [ad('1', 'Far', 'A truck on a road'), ...['2', '3', '4', '5', '6'].map(i => ad(i, 'Clay', `A ceramic mug, number ${i}`)), ad('7', 'Bean', 'Coffee as a gift')]
  const ids = shortlist(ads, ask, 10).map(a => a.id)
  assert.equal(ids.filter(i => '23456'.includes(i)).length, 3)
  assert.ok(ids.includes('7') && !ids.includes('1'))
  assert.equal(shortlist(ads, ask, 2).length, 2)
})

test('suggestions keep only ads we offered, once each, with a reason', () => {
  const ads = [ad('a', 'A', ''), ad('b', 'B', '')]
  const answer = [{ ad: 2, why: ' Shows  a gift ' }, { ad: 2, why: 'again' }, { ad: 9, why: 'no such ad' }, { ad: 1, why: '' }, null, 'x']
  assert.deepEqual(readSuggestions(JSON.stringify(answer), ads, 20).map(x => [x.ad.id, x.why]), [['b', 'Shows a gift']])
  assert.throws(() => readSuggestions('{}', ads, 20))
})

test('Pick for me goes round the sources and starts with the brand', () => {
  assert.deepEqual(takeTurns([['o1', 'o2', 'o3', 'o4'], ['c1'], ['l1', 'l2']], 6), ['o1', 'c1', 'l1', 'o2', 'l2', 'o3'])
  assert.deepEqual(takeTurns([[], [], ['l1']], 3), ['l1'])
  assert.deepEqual(takeTurns([['o1']], 0), [])
})

test('only comments with a pin get a number, in order', () => {
  const pin = { size: '4:5' as const, x: .5, y: .5 }
  assert.deepEqual(numberPins([{ pin }, { pin: null }, { pin }]).map(x => x.n), [1, null, 2])
})
