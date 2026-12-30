// Run: node --import jiti/register --test src/lib/requests/model.test.ts
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  adFileName, adFromFileName, checksDone, productPhotos, CHECK_QUESTIONS, conceptPlan, describeAds, EMPTY_ANSWERS, filePrefix, readAnswers, readChecks,
  requestMissing, reviewMissing, roundReady, sizeOf, type Answers, type Product,
} from './model'
import { brandReadiness, gapsToDecide } from './readiness'

test('20 ads are 10 concepts in A and B; an odd number ends on a single version', () => {
  assert.equal(conceptPlan(20).length, 10)
  assert.ok(conceptPlan(20).every(c => c.versions.length === 2))
  assert.deepEqual(conceptPlan(3), [{ n: 1, versions: ['A', 'B'] }, { n: 2, versions: ['A'] }])
  assert.equal(describeAds(20, 2), '20 ads: 10 concepts, each in two versions. 40 files in 2 sizes.')
  assert.equal(describeAds(1, 1), '1 ad: 1 concept in one version. 1 file in 1 size.')
})

test('9:16 files end in _vertical and 4:5 files have no ending', () => {
  assert.equal(adFileName('Harbor_Mug', 4, 'A', '4:5'), 'Harbor_Mug_04A')
  assert.equal(adFileName('Harbor_Mug', 4, 'A', '9:16'), 'Harbor_Mug_04A_vertical')
  assert.equal(filePrefix('Harbor', 'The Keepsake® Mug'), 'Harbor_KeepsakeMug')
  assert.equal(filePrefix('Çelik & Co', '日本'), 'CelikCo')
})

test('every name we hand out is read back to the same ad', () => {
  for (const size of ['4:5', '9:16', '1:1', '16:9'] as const) for (const v of ['A', 'B'] as const) {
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
const ctx = { gaps: [], products: [product], options: [{ id: 'a', kind: 'audience' as const, name: 'A', body: '' }, { id: 't', kind: 'tone' as const, name: 'T', body: '' }] }
const full: Answers = { ...EMPTY_ANSWERS, audienceId: 'a', toneId: 't', productIds: ['p'], ads: 20, due: '2027-01-05', landing: 'https://x.test', offerMode: 'none', showPrice: 'no', ideas: [{ desc: 'One shoe', link: '', image: '' }], confirmed: true }

test('a finished form has nothing missing; each hole is named on its step', () => {
  assert.deepEqual(requestMissing(full, ctx), [])
  const steps = (a: Partial<Answers>, c = ctx) => requestMissing({ ...full, ...a }, c).map(m => m.step)
  assert.deepEqual(steps({ audienceId: 't' }), [1], 'a tone is not an audience')
  assert.deepEqual(steps({ productIds: ['gone'] }), [2])
  assert.deepEqual(steps({}, { ...ctx, products: [{ ...product, photos: [], points: [{ feature: 'Leather', benefit: '' }] }] }), [2, 2])
  assert.deepEqual(steps({ offerMode: 'offer' }), [4])
  assert.deepEqual(steps({ landing: 'javascript:alert(1)' }), [3])
  assert.deepEqual(steps({ ideas: [{ desc: ' ', link: '', image: '' }] }), [5, 5])
})

test('a missing brand item needs a decision', () => {
  const c = { ...ctx, gaps: [{ key: 'logo', label: 'Logo', file: 'logo' }] }
  assert.equal(requestMissing(full, c).length, 1)
  assert.equal(requestMissing({ ...full, missing: { logo: 'go' } }, c).length, 0)
})

test('answers from the browser are cleaned', () => {
  const a = readAnswers({ ads: 5000, sizes: ['9:16', 'x', '4:5'], picks: [{ id: '1', image: 'javascript:1' }, null, { id: '2', image: 'https://x.test/2.jpg' }], ideas: 'no', missing: { logo: 'maybe' }, confirmed: 'yes' })
  assert.equal(a.ads, null)
  assert.deepEqual(a.sizes, ['4:5', '9:16'])
  assert.deepEqual(a.picks.map(p => p.id), ['2'])
  assert.deepEqual([a.ideas, a.missing, a.confirmed], [[], {}, false])
  assert.deepEqual(readAnswers(null), EMPTY_ANSWERS)
  assert.deepEqual(readAnswers({ sizes: [] }).sizes, [], 'unticking every size sticks')
})

test('an ad is ready when every size is in and every check is answered', () => {
  const yes = CHECK_QUESTIONS.map(q => ({ q, pass: true, note: '' }))
  const files = [{ size: '4:5' as const, path: '', url: '' }]
  assert.ok(checksDone(readChecks(yes)))
  assert.ok(!checksDone(readChecks(yes.slice(1))))
  assert.ok(!checksDone(readChecks([{ ...yes[0], pass: false }, ...yes.slice(1)])), 'a no has to say what is wrong')
  const r = { id: '', round: 1, checks: readChecks(yes), review: null, files }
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
  assert.deepEqual(gapsToDecide(r).map(g => g.key), ['dna', 'fonts'])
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
