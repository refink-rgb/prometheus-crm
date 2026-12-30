'use server'

import { DOC_KINDS, type DocKind } from '@/lib/brands/profile'
import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { autofillContract } from '@/lib/bfcm/contract-autofill'

// Revalidation rule of thumb: only invalidate '/' (the dashboard) when the
// mutation changes something the dashboard actually renders — the pipeline
// table reads name/due_date/is_complete/lp_stage/creatives_stage/lp_approved/
// creatives_approved, and the KPI strip reads brand count / MRR. For anything
// else, revalidate only the specific brand/project/pipeline paths.
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { canEdit } from '@/lib/permissions'
import type { EditorTrack, Stage } from '@/lib/types'
import { EDITOR_TRACK_META } from '@/lib/types'
import {
  actorFromUser,
  eventsEnabled,
  logEvents,
  STAGE_COLUMN_TO_TRACK,
  type PipelineEventInput,
} from '@/lib/events'
import { learnRules } from '@/lib/brands/learn-rules'
import { createNotifications } from '@/lib/notifications'
import { driveThumb } from './drive-thumb'
import { createServiceClient } from '@/lib/supabase/service'
import { lpMoveRefusal, lpMoveRoute } from '@/lib/lp-review'
import { momentCode } from '@/lib/moment-code'
import {
  BRAND_DOC_BUCKET, BRAND_DOC_TYPES,
  brandDocPath, safeDocName, asciiDocName, isUuid, MAX_BRAND_DOC_BYTES,
} from '@/lib/brand-docs'
import {
  BRIEF_BUCKET, BRIEF_TYPES, MAX_BRIEF_BYTES, MAX_PDF_PREVIEW_PAGES, BRIEF_IMAGE_URL_TTL_SECONDS,
  briefSourcePath, briefImagePath, readBriefImages, safeBriefName, type BriefImage,
} from '@/lib/project-briefs'
import { removeBriefFolder } from '@/lib/briefs/storage'
import type { DeckColumn } from '@/lib/brief-cheatsheet'
import { checkDeckLines, planDeckAdditions, type DeckSkipReason } from '@/lib/copy-deck'
import {
  ensureDeleteSubfolder,
  extractDriveFolderId,
  hasDriveServiceAccount,
  listDriveFolder,
  moveDriveFile,
} from '@/lib/drive'

export async function createBrand(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const name = formData.get('name') as string
  const raw = (formData.get('website') as string).trim()
  const website = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  const retainerRaw = (formData.get('monthly_retainer') as string)?.trim()
  const monthly_retainer = retainerRaw ? parseFloat(retainerRaw) : null
  const start_date = (formData.get('start_date') as string) || null
  const profit_engineer = (formData.get('profit_engineer') as string)?.trim() || null

  // Auto-assign next client number
  const { data: maxRow } = await supabase
    .from('brands')
    .select('client_number')
    .order('client_number', { ascending: false })
    .limit(1)
    .single()
  const client_number = ((maxRow?.client_number as number | null) ?? 0) + 1

  const { data, error } = await supabase
    .from('brands')
    .insert({
      name,
      website,
      created_by: user?.id ?? null,
      growth_strategist: user?.email ?? null,
      monthly_retainer,
      start_date,
      profit_engineer,
      pipeline_status: 'intro_contact',
      is_active: false,
      client_number,
    })
    .select()
    .single()

  if (error) throw new Error(error.message)

  redirect(`/brands/${data.id}`)
}

// Returns the redirect path so the client component can navigate itself.
// Never calls redirect() here — that breaks inside client-component try/catch.
export async function createProject(formData: FormData): Promise<{ redirect: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const brandId = formData.get('brand_id') as string
  const imageUrls = JSON.parse(formData.get('image_urls') as string) as Array<{ path: string; url: string }>

  // Needed for the moment code's brand half.
  const { data: brandRow } = await supabase.from('brands').select('name').eq('id', brandId).single()
  const brandName = (brandRow as { name: string } | null)?.name ?? ''

  const str = (key: string) => (formData.get(key) as string)?.trim() || null

  // Handle journey: use existing or create new
  let journey_id = str('journey_id')
  const newJourneyName = str('new_journey_name')

  if (!journey_id && newJourneyName) {
    const { data: newJourney, error: jErr } = await supabase
      .from('journeys')
      .insert({ brand_id: brandId, name: newJourneyName })
      .select()
      .single()
    if (jErr) throw new Error(jErr.message)
    journey_id = newJourney.id
  }

  const momentRaw = formData.get('marketing_moment') as string
  const marketing_moment = momentRaw === '1' ? 1 : momentRaw === '2' ? 2 : null

  // JSON-encoded arrays for headline/subcopy/eyebrow banks. Empty entries dropped
  // server-side so a bank with only 2 filled slots doesn't persist 3 empty strings.
  const jsonArr = (key: string): string[] | null => {
    const raw = formData.get(key) as string | null
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return null
      const cleaned = parsed.map(s => (typeof s === 'string' ? s.trim() : '')).filter(Boolean)
      return cleaned.length > 0 ? cleaned : null
    } catch { return null }
  }

  const { data, error } = await supabase
    .from('projects')
    .insert({
      brand_id: brandId,
      name: formData.get('name') as string,
      due_date: formData.get('due_date') as string,
      // The searchable code, minted here and frozen. A project reaches the
      // brief stage the moment it is created (lp_stage/creatives_stage default
      // to 'brief'), so this is that moment.
      moment_code: momentCode(
        brandName,
        formData.get('name') as string,
        formData.get('due_date') as string,
      ),
      stage_brief_due_date:           str('stage_brief_due_date'),
      stage_in_progress_due_date:     str('stage_in_progress_due_date'),
      stage_internal_review_due_date: str('stage_internal_review_due_date'),
      stage_client_review_due_date:   str('stage_client_review_due_date'),
      offer_description: str('offer_description'),
      offer: str('offer'),
      headline: str('headline'),
      body_copy: str('body_copy'),
      supporting_message: str('supporting_message'),
      cta: str('cta'),
      journey_id,
      marketing_moment,
      page_type: str('page_type'),
      product_featured: str('product_featured'),
      product_description: str('product_description'),
      retail_price: str('retail_price'),
      offer_dynamics_type: str('offer_dynamics_type'),
      competitor_reference: str('competitor_reference'),
      client_ad_inspiration: str('client_ad_inspiration'),
      ad_copy_primary_text: str('ad_copy_primary_text'),
      ad_copy_description: str('ad_copy_description'),
      ad_copy_url: str('ad_copy_url'),
      ad_headlines: jsonArr('ad_headlines'),
      ad_subcopies: jsonArr('ad_subcopies'),
      ad_eyebrows: jsonArr('ad_eyebrows'),
      product_images_link: str('product_images_link'),
      lp_editor_id: str('lp_editor_id'),
      creative_editor_id: str('creative_editor_id'),
      created_by: user?.id ?? null,
    })
    .select()
    .single()

  if (error) throw new Error(error.message)

  if (imageUrls.length > 0) {
    const { error: imgErr } = await supabase.from('project_images').insert(
      imageUrls.map(({ path, url }) => ({
        project_id: data.id,
        storage_path: path,
        storage_url: url,
      }))
    )
    if (imgErr) throw new Error(`Failed to attach project images: ${imgErr.message}`)
  }

  revalidatePath(`/brands/${brandId}`)
  return { redirect: `/brands/${brandId}/projects/${data.id}` }
}

// ── Sending creatives to the client ─────────────────────────────────────────
//
// Entering client_review on the creatives track IS "sent to client" — it emits
// the sent_to_client event and the client's review link starts showing the set.
// If nothing is client_visible, that link is an empty page with the client's
// name on it.
//
// Enforced HERE and not only in the UI, because four different surfaces move a
// stage — the stage tracker, the Next-step bar, a Kanban drag, and the combined
// two-track move — and a check in three of them is a check in none.

export interface ClientVisibility {
  /** Creatives on the project, hidden ones excluded. */
  total: number
  /** Of those, how many the client can actually see. */
  visible: number
}

export async function creativeClientVisibility(projectId: string): Promise<ClientVisibility> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data } = await supabase
    .from('creative_assets')
    .select('client_visible')
    .eq('project_id', projectId)
    .eq('is_hidden', false)

  const rows = (data ?? []) as { client_visible: boolean | null }[]
  return { total: rows.length, visible: rows.filter(r => r.client_visible).length }
}

/** Throws when a creatives track is being sent to a client with nothing to show. */
async function assertCreativesSendable(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectId: string,
) {
  const { data } = await supabase
    .from('creative_assets')
    .select('client_visible')
    .eq('project_id', projectId)
    .eq('is_hidden', false)

  const rows = (data ?? []) as { client_visible: boolean | null }[]
  if (rows.length === 0) {
    throw new Error('This project has no creatives yet, so there is nothing for the client to review. Sync the Drive folder first.')
  }
  if (!rows.some(r => r.client_visible)) {
    throw new Error(`None of the ${rows.length} creatives are visible to the client, so the review link would be empty. Tick "Visible to client" on the ones you want to send, or use "Send approved to client".`)
  }
}

// The LP review flow's sub-step and submission (lib/lp-review.ts) describe only
// the current stay in Internal Review, so they are cleared whenever the LP
// track is anywhere else. Conditional on the stage AFTER the write: moving a
// card whose LP is already in Internal Review keeps its sub-step. Best-effort —
// before 20261013_add_lp_review_flow.sql runs the columns do not exist (42703
// from Postgres, PGRST204 from PostgREST's schema cache), and that must never
// fail the stage move it follows.
async function settleLpReviewState(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectId: string,
) {
  const { error } = await supabase
    .from('projects')
    .update({ lp_internal_step: null, lp_submission: null })
    .eq('id', projectId)
    .neq('lp_stage', 'internal_review')
    .or('lp_internal_step.not.is.null,lp_submission.not.is.null')
  if (error && error.code !== '42703' && error.code !== 'PGRST204') {
    console.error('[settleLpReviewState]', error.message)
  }
}

export async function updateProjectStage(
  projectId: string,
  brandId: string,
  track: 'lp_stage' | 'creatives_stage',
  stage: Stage
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (track === 'creatives_stage' && stage === 'client_review') {
    await assertCreativesSendable(supabase, projectId)
  }

  // Event log needs the from-stage, so read before writing. Skipped when
  // instrumentation is killed via PROMETHEUS_EVENTS_DISABLED — except for an LP
  // move, which always needs it for the review-flow gate below.
  const prev = eventsEnabled() || track === 'lp_stage'
    ? (await supabase.from('projects').select('lp_stage, creatives_stage, marketing_moment').eq('id', projectId).single()).data
    : null

  // LP review flow (lib/lp-review.ts): a landing page enters Internal Review
  // only through the checklist and reaches the client only through internal
  // review + discount. The rail and the board route those moves to their own
  // actions first, so this is the backstop for anything that did not.
  if (track === 'lp_stage') {
    const refusal = lpMoveRefusal(lpMoveRoute(prev?.lp_stage, stage))
    if (refusal) throw new Error(refusal)
  }

  const { error } = await supabase
    .from('projects')
    .update({ [track]: stage })
    .eq('id', projectId)

  if (!error && track === 'lp_stage') await settleLpReviewState(supabase, projectId)

  if (!error && prev && prev[track] !== stage) {
    const actor = actorFromUser(user)
    const eventTrack = STAGE_COLUMN_TO_TRACK[track]
    const events: PipelineEventInput[] = [{
      event_type: 'stage_changed',
      card_id: projectId,
      brand_id: brandId,
      track: eventTrack,
      from_stage: prev[track],
      to_stage: stage,
      ...actor,
      payload: { marketing_moment: prev.marketing_moment },
    }]
    // Entering Client Review IS the "sent to client" signal for a track
    // (per the signed-off Phase 0 semantics).
    if (stage === 'client_review') {
      events.push({
        event_type: 'sent_to_client',
        card_id: projectId,
        brand_id: brandId,
        track: eventTrack,
        ...actor,
        payload: { via: 'stage_change' },
      })
    }
    await logEvents(events)
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/')
}

// One kanban drag / complete-click moves BOTH tracks — that's up to two
// track-scoped stage_changed events, and only for tracks that actually moved.
function bothTrackStageEvents(
  projectId: string,
  brandId: string,
  prev: { lp_stage: Stage; creatives_stage: Stage; marketing_moment: number | null },
  stage: Stage,
  actor: { actor_id: string; actor_label: string },
): PipelineEventInput[] {
  const events: PipelineEventInput[] = []
  for (const column of ['lp_stage', 'creatives_stage'] as const) {
    if (prev[column] === stage) continue
    const track = STAGE_COLUMN_TO_TRACK[column]
    events.push({
      event_type: 'stage_changed',
      card_id: projectId,
      brand_id: brandId,
      track,
      from_stage: prev[column],
      to_stage: stage,
      ...actor,
      payload: { marketing_moment: prev.marketing_moment },
    })
    if (stage === 'client_review') {
      events.push({
        event_type: 'sent_to_client',
        card_id: projectId,
        brand_id: brandId,
        track,
        ...actor,
        payload: { via: 'stage_change' },
      })
    }
  }
  return events
}

// Combined stage update — used by the pipeline kanban drag-drop, which always
// moves both LP and Creatives to the same column. One UPDATE + one server call
// instead of two, so the optimistic UI settles faster.
export async function updateProjectStagesBoth(
  projectId: string,
  brandId: string,
  stage: Stage
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (stage === 'client_review') {
    await assertCreativesSendable(supabase, projectId)
  }

  // Always read: the LP half of this move goes through the review-flow gate.
  const prev = (await supabase.from('projects').select('lp_stage, creatives_stage, marketing_moment').eq('id', projectId).single()).data

  // Same backstop as updateProjectStage — the board routes gated LP moves to
  // their own actions and moves the creatives separately.
  const refusal = lpMoveRefusal(lpMoveRoute(prev?.lp_stage, stage))
  if (refusal) throw new Error(refusal)

  const { error } = await supabase
    .from('projects')
    .update({ lp_stage: stage, creatives_stage: stage })
    .eq('id', projectId)

  if (!error) await settleLpReviewState(supabase, projectId)

  if (!error && prev) {
    await logEvents(bothTrackStageEvents(projectId, brandId, prev, stage, actorFromUser(user)))
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/')
  revalidatePath('/pipeline')
}

// Inline edit of a single stage's target date from the pipeline board, so a PM
// can set/clear a phase deadline without opening the project. Manual by design
// — the board is where these dates get managed. Pass `date` as YYYY-MM-DD, or
// null to clear. Only the four in-flight stages carry a date column;
// revisions/live are rejected.
const STAGE_DUE_COLUMN: Partial<Record<Stage, string>> = {
  brief:           'stage_brief_due_date',
  in_progress:     'stage_in_progress_due_date',
  internal_review: 'stage_internal_review_due_date',
  client_review:   'stage_client_review_due_date',
}

export async function updateProjectStageDueDate(
  projectId: string,
  brandId: string,
  stage: Stage,
  date: string | null
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const column = STAGE_DUE_COLUMN[stage]
  if (!column) throw new Error(`Stage "${stage}" has no target date.`)

  const { error } = await supabase
    .from('projects')
    .update({ [column]: date })
    .eq('id', projectId)
  if (error) throw new Error(error.message)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/pipeline')
  revalidatePath('/calendar')
}

// Assign (or clear) a track's editor straight from a pipeline card. Returns
// { error } instead of throwing — prod masks thrown server-action messages
// (repo convention since the offer-save fix).
export async function updateProjectEditor(
  projectId: string,
  brandId: string,
  track: 'lp' | 'creative',
  editorId: string | null,
): Promise<{ error?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) return { error: 'Not authorized.' }

  const column = track === 'lp' ? 'lp_editor_id' : 'creative_editor_id'

  // The roster flags are the contract: a card must not be assignable to
  // someone the team roster doesn't list for that track.
  if (editorId) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('id, is_lp_editor, is_creative_editor')
      .eq('id', editorId)
      .maybeSingle()
    const capable = track === 'lp' ? profile?.is_lp_editor : profile?.is_creative_editor
    if (!capable) return { error: 'That person is not on the roster for this track.' }
  }

  // Read first so the change can be logged. The leaderboard credits work to
  // whoever held the track at the time, replayed from these events; this path
  // used to write the assignment and log nothing.
  const prev = eventsEnabled()
    ? (await supabase.from('projects').select(column).eq('id', projectId).single()).data
    : null

  const { error } = await supabase
    .from('projects')
    .update({ [column]: editorId })
    .eq('id', projectId)
  if (error) return { error: error.message }

  const prevEditor = prev ? (prev as unknown as Record<string, string | null>)[column] : null
  if (prev && prevEditor !== editorId) {
    await logEvents([{
      event_type: 'assigned',
      card_id: projectId,
      brand_id: brandId,
      track,
      ...actorFromUser(user),
      payload: { assignee_id: editorId, previous_assignee_id: prevEditor, via: 'pipeline_card' },
    }])
  }

  revalidatePath('/pipeline')
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return {}
}

export async function updateProjectDeliverable(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const projectId = formData.get('project_id') as string
  const brandId = formData.get('brand_id') as string

  await supabase
    .from('projects')
    .update({
      lp_url: formData.get('lp_url') as string || null,
      creatives_notes: formData.get('creatives_notes') as string || null,
      shopify_coupon_code: (formData.get('shopify_coupon_code') as string)?.trim() || null,
      motion_link: (formData.get('motion_link') as string)?.trim() || null,
    })
    .eq('id', projectId)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function toggleProjectRevisions(projectId: string, brandId: string, value: boolean) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { error } = await supabase
    .from('projects')
    .update({ needs_revisions: value })
    .eq('id', projectId)

  // Flipping revisions ON = the PM logging a client revision request (card
  // level — the flag isn't track-scoped). Flipping it off is bookkeeping.
  if (!error && value) {
    await logEvents([{
      event_type: 'client_responded',
      card_id: projectId,
      brand_id: brandId,
      ...actorFromUser(user),
      payload: { response_type: 'revision_requested', via: 'needs_revisions_toggle' },
    }])
  }

  // needs_revisions is not shown on the dashboard — skip '/'.
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function markProjectComplete(projectId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const prev = eventsEnabled()
    ? (await supabase.from('projects').select('lp_stage, creatives_stage, marketing_moment').eq('id', projectId).single()).data
    : null

  // Completing archives the project; it does NOT invent a terminal stage. Both
  // tracks are already at 'live' (the button only appears then), and pinning
  // them to 'live' keeps a completed project readable — it stays a normal
  // project row with its real stages, deliverables and history intact, just
  // filtered out of the in-flight boards by is_complete.
  const { error } = await supabase
    .from('projects')
    .update({ is_complete: true, lp_stage: 'live', creatives_stage: 'live' })
    .eq('id', projectId)

  if (error) throw new Error(error.message)
  await settleLpReviewState(supabase, projectId)

  if (prev) {
    await logEvents(bothTrackStageEvents(projectId, brandId, prev, 'live', actorFromUser(user)))
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/')
}

export async function updateBrandDetails(formData: FormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const brandId = formData.get('brand_id') as string
  const retainerRaw = (formData.get('monthly_retainer') as string)?.trim()
  const monthly_retainer = retainerRaw ? parseFloat(retainerRaw) : null
  const start_date = (formData.get('start_date') as string) || null
  const growth_strategist = (formData.get('growth_strategist') as string)?.trim() || null
  const clientStatus = formData.get('client_status') as string
  const is_trial = clientStatus === 'trial'
  const is_active = clientStatus === 'active' || clientStatus === 'trial'
  const profit_engineer = (formData.get('profit_engineer') as string)?.trim() || null
  const pipeline_status = (formData.get('pipeline_status') as string) || 'active'
  const brand_notes = (formData.get('brand_notes') as string)?.trim() || null
  const onboarding_transcript = (formData.get('onboarding_transcript') as string)?.trim() || null

  // Meta ad account — feeds the Results tab's tracking form as a select.
  // Accepts a bare numeric id and normalizes it to act_…; blank clears it.
  const adAccountRaw = (formData.get('meta_ad_account_id') as string)?.trim() ?? ''
  let meta_ad_account_id: string | null = null
  if (adAccountRaw !== '') {
    if (/^act_\d+$/.test(adAccountRaw)) meta_ad_account_id = adAccountRaw
    else if (/^\d+$/.test(adAccountRaw)) meta_ad_account_id = `act_${adAccountRaw}`
    else throw new Error('Meta ad account ID must look like act_1234567890.')
  }

  // Only the fields this form actually carries. A form without a growth
  // strategist (or notes) field must not save them as empty: that silently
  // cleared both on every save.
  const core: Record<string, unknown> = { monthly_retainer, start_date, is_active, is_trial, profit_engineer, pipeline_status }
  if (formData.has('growth_strategist')) core.growth_strategist = growth_strategist
  if (formData.has('brand_notes')) core.brand_notes = brand_notes

  const { error } = await supabase
    .from('brands')
    .update({ ...core, ...(formData.has('onboarding_transcript') ? { onboarding_transcript } : {}), meta_ad_account_id })
    .eq('id', brandId)

  if (error) throw new Error(error.message)

  revalidatePath(`/brands/${brandId}`)
}

export async function updateBrandPipelineStatus(
  brandId: string,
  newStatus: 'intro_contact' | 'discovery_call' | 'offer_prep' | 'active',
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  await supabase
    .from('brands')
    .update({ pipeline_status: newStatus })
    .eq('id', brandId)

  // Dashboard doesn't render pipeline_status; the financials page does.
  revalidatePath('/pipeline')
  revalidatePath('/financials')
  revalidatePath(`/brands/${brandId}`)
}

export async function generateShareToken(projectId: string): Promise<string> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated.')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { randomBytes } = await import('crypto')
  const token = randomBytes(20).toString('hex')

  await supabase
    .from('projects')
    .update({ share_token: token })
    .eq('id', projectId)

  return token
}

// Fields we need off `projects` to route client-feedback signals to the right
// teammate and know whether to advance the stage.
type FeedbackProject = {
  id: string
  brand_id: string | null
  lp_editor_id: string | null
  creative_editor_id: string | null
  created_by: string | null
  lp_stage: Stage
  creatives_stage: Stage
}
const FEEDBACK_PROJECT_COLS = 'id, brand_id, lp_editor_id, creative_editor_id, created_by, lp_stage, creatives_stage'

// Emitted when a client acts on the public review link (comment / revision /
// approval). Nudges the assigned editor for the affected track and — for
// feedback & revision requests only (never a clean approval) — advances a track
// that is still "Client Review" into "Revisions". Fully best-effort: a missing
// notifications/events table never blocks the client's action.
async function emitClientFeedback(
  supabase: ReturnType<typeof createServiceClient>,
  opts: {
    project: FeedbackProject
    track: 'lp' | 'creative'
    kind: 'comment' | 'revision' | 'approval'
    authorName: string
    title: string
    body: string
    commentId?: string | null
    advance: boolean
  },
) {
  const { project, track, authorName, title, body, commentId, advance, kind } = opts
  const stageCol = track === 'lp' ? 'lp_stage' : 'creatives_stage'
  const editorId = track === 'lp' ? project.lp_editor_id : project.creative_editor_id
  // Fall back to the project creator so feedback is never dropped silently when
  // no editor is assigned to that track yet.
  const recipient = editorId ?? project.created_by ?? null

  if (recipient) {
    await createNotifications([{
      recipient_id: recipient,
      actor_id: null, // the client is not a profile
      actor_label: authorName,
      type: 'client_feedback',
      project_id: project.id,
      brand_id: project.brand_id,
      comment_id: commentId ?? null,
      title,
      body,
      link: project.brand_id
        ? `/brands/${project.brand_id}/projects/${project.id}#client-feedback`
        : null,
    }])
  }

  if (advance && project[stageCol] === 'client_review') {
    // Atomic guard: the .eq(stageCol,'client_review') means a track that has
    // already shipped (live/done) is never dragged backwards by a late comment.
    const { error } = await supabase
      .from('projects')
      .update({ [stageCol]: 'revisions' })
      .eq('id', project.id)
      .eq(stageCol, 'client_review')
    if (!error) {
      if (eventsEnabled()) {
        try {
          await logEvents([{
            event_type: 'stage_changed',
            card_id: project.id,
            brand_id: project.brand_id,
            track,
            from_stage: 'client_review',
            to_stage: 'revisions',
            actor_label: 'client',
            payload: { via: 'review_link', kind },
          }])
        } catch (err) {
          console.error('[emitClientFeedback] event log failed:', err)
        }
      }
      if (project.brand_id) {
        revalidatePath(`/brands/${project.brand_id}/projects/${project.id}`)
        revalidatePath('/') // pipeline/kanban render stage
      }
    }
  }
}

export async function addProjectComment(
  token: string,
  authorName: string,
  content: string,
  extras?: {
    track?: 'lp' | 'image' | 'general' | 'note'
    asset_id?: string
    pin_x?: number
    pin_y?: number
    section_tag?: string
    attachment_urls?: string[]
  }
) {
  // Anonymous client review action — service role (share_token authorizes).
  // The anon client is blocked by RLS, so a client's comment/note would
  // silently fail to save.
  const supabase = createServiceClient()

  const { data: project } = await supabase
    .from('projects')
    .select(FEEDBACK_PROJECT_COLS)
    .eq('share_token', token)
    .single()

  if (!project) throw new Error('Invalid review link.')

  const cleanedAttachments = (extras?.attachment_urls ?? []).filter(u => typeof u === 'string' && u.length > 0)

  const commentTrack = extras?.track ?? 'general'
  const { data: inserted } = await supabase
    .from('project_comments')
    .insert({
      project_id: project.id,
      author_name: authorName.trim(),
      content: content.trim(),
      track: commentTrack,
      asset_id: extras?.asset_id ?? null,
      pin_x: extras?.pin_x ?? null,
      pin_y: extras?.pin_y ?? null,
      section_tag: extras?.section_tag ?? null,
      attachment_urls: cleanedAttachments.length > 0 ? cleanedAttachments : null,
      // Comments from the public review link are always client-facing.
      audience: 'client',
    })
    .select('id')
    .single()

  // A client comment on a creative marks that creative as needing changes.
  //
  // Asked for by Roberto after Jaspen hit the mismatch on Bather: the "Needs
  // changes" tile read 2 while the "Comments" tile read 40, because the client
  // clicked the flag twice and then just typed. The two tiles measured different
  // things, so an editor could not tell how much work was actually waiting.
  //
  // Only the CLIENT-facing status column. internal_status is the team's own
  // verdict and is left alone — an editor who approved something internally
  // should not have that silently reversed by a client remark.
  //
  // Not applied to an already-rejected asset: rejected is a stronger verdict
  // than needs_revision and downgrading it would lose information.
  if (commentTrack === 'image' && extras?.asset_id) {
    const { error: flagErr } = await supabase
      .from('creative_assets')
      .update({ status: 'needs_revision' })
      .eq('id', extras.asset_id)
      .eq('project_id', project.id)
      .neq('status', 'rejected')
    if (flagErr) console.error('[addProjectComment] could not flag asset:', flagErr.message)
  }

  // Notify the assigned editor and (for review feedback, not a general message)
  // move the track into Revisions. Image comments belong to the creative editor;
  // LP/general to the LP editor. A 'note' is chatter in the Notes thread — it
  // pings the LP editor but never advances the stage.
  const name = authorName.trim() || 'Anonymous'
  const fbTrack: 'lp' | 'creative' = commentTrack === 'image' ? 'creative' : 'lp'
  const title =
    commentTrack === 'image' ? `${name} commented on a creative`
    : commentTrack === 'note' ? `${name} sent a message`
    : `${name} left landing page feedback`
  await emitClientFeedback(supabase, {
    project: project as FeedbackProject,
    track: fbTrack,
    kind: 'comment',
    authorName: name,
    title,
    body: content.trim().slice(0, 140),
    commentId: (inserted as { id?: string } | null)?.id ?? null,
    advance: commentTrack !== 'note',
  })

  // Anything in the comment that applies beyond this one piece becomes a client
  // rule, after the client has their answer.
  const p = project as FeedbackProject, commentId = (inserted as { id?: string } | null)?.id
  if (p.brand_id && commentId && content.trim()) {
    const brandId = p.brand_id
    after(() => learnRules(supabase, brandId, [{
      text: content.trim(), projectId: p.id, projectCommentId: commentId,
      about: commentTrack === 'image' ? 'an ad' : commentTrack === 'lp' ? 'a landing page' : 'the project',
    }], { to: [(fbTrack === 'creative' ? p.creative_editor_id : p.lp_editor_id) ?? p.created_by], link: `/brands/${brandId}?tab=feedback` }))
  }

  revalidatePath(`/review/${token}`)
}

// Authed-only: delete a comment from the client review page. Gated by the same
// canEdit() check used everywhere else — anonymous client viewers can't
// trigger this even if they discover the action.
export async function deleteProjectComment(commentId: string, token: string) {
  const auth = await createClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) throw new Error('Not authorized.')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // project_comments RLS has no UPDATE/DELETE policy for the authenticated role,
  // so a delete through the user-session client is silently dropped (0 rows, no
  // error) and the comment reappears on refresh. Route the write through the
  // service-role client — same pattern as addProjectComment. Authorization is
  // unchanged: canEdit above + the share_token ownership check below.
  const supabase = createServiceClient()

  const { data: comment } = await supabase
    .from('project_comments')
    .select('project_id')
    .eq('id', commentId)
    .single()
  if (!comment) throw new Error('Comment not found.')

  const { data: project } = await supabase
    .from('projects')
    .select('id, brand_id')
    .eq('share_token', token)
    .single()
  if (!project || project.id !== comment.project_id) {
    throw new Error('Comment does not belong to this review link.')
  }

  const { error } = await supabase
    .from('project_comments')
    .delete()
    .eq('id', commentId)
  if (error) throw new Error(error.message)

  revalidatePath(`/review/${token}`)
  revalidatePath(`/brands/${project.brand_id}/projects/${project.id}`)
  revalidatePath(`/brands/${project.brand_id}/projects/${project.id}/internal-review`)
}

// Delete a note from the internal project view — same underlying row as
// deleteProjectComment, but scoped by projectId instead of a share token so
// it works even when no client review link has been generated yet. Deleting
// here removes the note from the client portal too (same DB row).
export async function deleteInternalNote(commentId: string, projectId: string, brandId: string) {
  const auth = await createClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) throw new Error('Not authorized.')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Same project_comments RLS gap as deleteProjectComment — the DELETE is
  // silently dropped through the user-session client, so the note returns on
  // refresh. Service-role write; canEdit + ownership check below still gate it.
  const supabase = createServiceClient()

  const { data: comment } = await supabase
    .from('project_comments')
    .select('project_id')
    .eq('id', commentId)
    .single()
  if (!comment || comment.project_id !== projectId) {
    throw new Error('Note does not belong to this project.')
  }

  const { error } = await supabase
    .from('project_comments')
    .delete()
    .eq('id', commentId)
  if (error) throw new Error(error.message)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/review', 'layout')
}

// Mark a piece of client feedback handled (or reopen it) from the internal
// Client Feedback panel. Internal-only + canEdit-gated; the client review link
// never reads resolved_at, so this never changes what the client sees.
export async function toggleCommentResolved(
  commentId: string,
  projectId: string,
  brandId: string,
  resolved: boolean,
) {
  const auth = await createClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) throw new Error('Not authorized.')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // See deleteProjectComment: project_comments has no UPDATE policy for the
  // authenticated role, so this resolve toggle is silently dropped through the
  // user-session client and reverts on refresh. Write via the service-role
  // client; canEdit above + the project-ownership check below still gate it.
  const supabase = createServiceClient()

  const { data: comment } = await supabase
    .from('project_comments')
    .select('project_id')
    .eq('id', commentId)
    .single()
  if (!comment || comment.project_id !== projectId) {
    throw new Error('Comment does not belong to this project.')
  }

  const { data: updated, error } = await supabase
    .from('project_comments')
    .update({ resolved_at: resolved ? new Date().toISOString() : null })
    .eq('id', commentId)
    .select('asset_id, audience')
    .maybeSingle()
  if (error) throw new Error(error.message)

  await followComments(supabase, projectId, (updated as { asset_id: string | null } | null)?.asset_id ?? null)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
}

/**
 * The creative's own verdict follows its client comments.
 *
 * Ticking off the last open client comment means "we have done what they
 * asked", which is exactly what internal_status 'revised' says — but it was a
 * second, separate click on another screen, so it kept not happening and
 * Client review showed nothing to say an ad had been dealt with (Jaspen,
 * 22 Sep). Re-opening a comment puts it back to 'needs_revision'.
 *
 * Only ever moves between pending/needs_revision and revised: an approved or
 * rejected ad has had a real decision made about it, and this must not undo it.
 * The CLIENT's own `status` column is never touched — their verdict is theirs.
 */
async function followComments(
  supabase: ReturnType<typeof createServiceClient>,
  projectId: string,
  assetId: string | null,
): Promise<void> {
  if (!assetId) return                                   // a landing-page comment, not a creative
  const { data: asset } = await supabase
    .from('creative_assets')
    .select('internal_status')
    .eq('id', assetId)
    .eq('project_id', projectId)
    .maybeSingle()
  const now = (asset as { internal_status: string | null } | null)?.internal_status ?? 'pending'

  // Client comments only — an internal note of our own is not the client
  // waiting on us. (audience is NOT NULL, so there is no third case.)
  const clientComments = () => supabase
    .from('project_comments')
    .select('id', { count: 'exact', head: true })
    .eq('asset_id', assetId)
    .neq('audience', 'internal')
  const { count: total, error } = await clientComments()
  // No client comment ever = nothing was addressed. Without this, an ad with
  // none would read as "all of them are ticked off" and go straight to Revised.
  if (error || !total) return
  const { count: openCount, error: openErr } = await clientComments().is('resolved_at', null)
  if (openErr) return
  const open = openCount ?? 0

  const next = open === 0
    ? (now === 'pending' || now === 'needs_revision' ? 'revised' : null)
    : (now === 'revised' ? 'needs_revision' : null)
  if (!next) return

  await supabase.from('creative_assets').update({ internal_status: next }).eq('id', assetId)
}

// Edit a note you wrote.
//
// Asked for by Jaspen, 3 Sep: a note with a typo, or an instruction that turned
// out to be wrong, could only be deleted and retyped — which loses its place in
// the thread and any reply under it.
//
// Authorship is proved by author_id, never by author_name. The same person is
// stored as "roberto" from the internal-review screen and "Roberto" from the
// project page, and the author_name on a client row is a free-text box the
// client typed themselves. Only the UUID is trustworthy.
export async function editInternalComment(
  commentId: string,
  projectId: string,
  brandId: string,
  content: string,
) {
  const text = content.trim()
  if (!text) throw new Error('A note cannot be empty.')

  const auth = await createClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) throw new Error('Not authorized.')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Same project_comments RLS gap as deleteProjectComment and
  // toggleCommentResolved: no UPDATE policy for the authenticated role, so this
  // write would be silently dropped (0 rows, no error) through the user-session
  // client and the old text would return on refresh. Service-role write;
  // canEdit above plus the three checks below still gate it.
  const supabase = createServiceClient()

  const { data: commentRaw } = await supabase
    .from('project_comments')
    .select('project_id, audience, author_id')
    .eq('id', commentId)
    .single()
  if (!commentRaw) throw new Error('Note not found.')
  const row = commentRaw as { project_id: string; audience: string; author_id: string | null }

  if (row.project_id !== projectId) throw new Error('Note does not belong to this project.')
  // We never rewrite a client's own words.
  if (row.audience !== 'internal') throw new Error('Client feedback cannot be edited.')
  // Your own notes only. canEdit is a ROLE check, not an ownership check —
  // everyone on staff passes it, so without this anyone could rewrite a
  // colleague's note and leave the colleague's name on it. A NULL author_id
  // (client-written, or written before the column existed) never matches.
  if (!row.author_id || row.author_id !== user.id) {
    throw new Error('You can only edit your own notes.')
  }

  const { error } = await supabase
    .from('project_comments')
    .update({ content: text, edited_at: new Date().toISOString() })
    .eq('id', commentId)
  if (error) throw new Error(error.message)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  revalidatePath('/review', 'layout')
}

export interface DriveSyncResult {
  /** Files in the folder. */
  total: number
  /** Rows created — genuinely new ads. */
  added: number
  /** New Drive files recognised as fixes to a creative already here. */
  revised: number
  /** Existing rows refreshed in place. */
  updated: number
  /** Live creatives no longer in the folder. */
  hidden: number
  /** Named so the UI can say WHY something was left out. */
  skipped: string[]
  /** Videos waiting to be copied into CRM storage. The caller starts the import. */
  videosQueued: number
}

/**
 * A sync that stopped on purpose. RETURNED, not thrown: Next strips the message
 * from a thrown Server Action error in production, and the editor saw only
 * "An error occurred in the Server Components render" with no idea why.
 */
export interface DriveSyncRefusal {
  refused: 'empty-folder' | 'no-overlap'
  message: string
  /** Live creatives that would have been hidden. */
  live: number
}

export async function syncDriveImages(
  projectId: string,
  brandId: string,
  folderUrl: string,
  opts: { replaceAll?: boolean } = {},
): Promise<DriveSyncResult | DriveSyncRefusal> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Auth is now handled inside listDriveFolder (prefers SA, falls back to API key).
  const folderId = extractDriveFolderId(folderUrl)

  // ── ORDER MATTERS, and it used to be wrong ────────────────────────────────
  //
  // This ran: write drive_folder_url -> list the folder -> HIDE everything not
  // in the listing -> upsert. Three ways that lost work:
  //
  //   1. The URL was saved before we knew it was good, so a typo left the
  //      project pointing at a folder that does not exist.
  //   2. The hide ran before the upsert, so a failure or a timeout in between
  //      left every creative on the project hidden.
  //   3. An empty listing — wrong link, folder renamed, access revoked — hid
  //      EVERY asset and returned 0 as if that were a normal result.
  //
  // Now: read first, refuse anything that looks like a mistake, and only then
  // write. Nothing is hidden until the new set is safely in.
  const imageFiles = await listDriveFolder(folderId)

  const { data: existing } = await supabase
    .from('creative_assets')
    .select('id, drive_file_id, is_hidden, name, revision_url, status, thumbnail_url, media_type, video_url, video_status')
    .eq('project_id', projectId)
  const live = (existing ?? []).filter(a => !a.is_hidden)
  const { isVideoMime } = await import('@/lib/creative-media')
  // One Drive file's version, as the importer stamps it into the copy's path.
  // A copy whose path carries the same stamp is already this exact file.
  const videoKey = (f: { id: string; modifiedTime?: string }) => `${f.id}@${Date.parse(f.modifiedTime ?? '') || 0}`
  const hasCopy = (url: string | null | undefined, key: string) => !!url && url.includes(key.replace('@', '-'))

  // An empty folder is almost always a bad link rather than a deliberate purge.
  // Refuse rather than quietly emptying the project.
  if (imageFiles.length === 0) {
    if (live.length > 0) {
      // Never overridable: an empty folder syncs nothing, so "replace all" here
      // would only hide work. Archiving lives in Bulk actions.
      return {
        refused: 'empty-folder',
        live: live.length,
        message: `That folder has no images or videos we can see, but this project has ${live.length} creative${live.length === 1 ? '' : 's'}. `
          + 'Nothing was changed — check the link, and that the folder is shared with us.',
      }
    }
    // Nothing there and nothing to lose: record the folder and stop.
    await supabase.from('projects').update({ drive_folder_url: folderUrl }).eq('id', projectId)
    revalidatePath(`/brands/${brandId}/projects/${projectId}`)
    revalidatePath(`/preview/project/${projectId}`)
    return { total: 0, added: 0, revised: 0, updated: 0, hidden: 0, skipped: [], videosQueued: 0 }
  }

  const driveFileIds = imageFiles.map(f => f.id)
  let toHide = live.filter(a => !driveFileIds.includes(a.drive_file_id))

  // Wiping the whole visible set is a legitimate thing to want, but it is never
  // a thing to do by accident — a folder that shares no files at all with what
  // is on the project is a different folder, not an updated one.
  //
  // Matched BY NAME as well as by file id. Re-uploading every ad (rather than
  // editing each in place) gives every file a new id under the same name, which
  // is the same folder with fixes in it, not a different one. Judged on ids
  // alone, the routine "re-export the whole batch" pass was refused outright.
  const { normaliseAssetName } = await import('@/lib/asset-match')
  const driveNames = new Set(imageFiles.map(f => normaliseAssetName(f.name)).filter(Boolean))
  const strangers = toHide.filter(a => !driveNames.has(normaliseAssetName(a.name ?? '')))
  if (live.length > 0 && strangers.length === live.length && !opts.replaceAll) {
    return {
      refused: 'no-overlap',
      live: live.length,
      message: `That folder shares no files or filenames with the ${live.length} creative${live.length === 1 ? '' : 's'} already here, `
        + 'so syncing would hide all of them. Nothing was changed — check you pasted the right folder.',
    }
  }

  // ── Is a new file a NEW AD, or a FIX to one already here? ─────────────────
  //
  // Drive lets two files share a name in one folder — it asks "keep both or
  // replace", and most people click through. "Keep both" gives the fix a new
  // file ID, and keying the upsert on that ID turned every fix into a TWIN of
  // the ad it fixed: same filename, no comments, no approval, no link between
  // them. The grid, the comment feed and the bulk matcher all identify a
  // creative by its filename, so nothing downstream could tell them apart.
  //
  // So: a new file whose name matches a live creative is that creative's
  // revision, not a new ad. Same rule the bulk uploader uses, applied here.
  const knownIds = new Set((existing ?? []).map(a => a.drive_file_id))
  // Keyed by kind as well as name: a video called "hero" is not a fix for an
  // image called "hero", and attaching one to the other would put an .mp4
  // where every viewer expects a picture.
  const kindOf = (mime: string | null | undefined, mediaType?: string | null) =>
    mediaType === 'video' || isVideoMime(mime) ? 'video' : 'image'
  const byName = new Map<string, { id: string; drive_file_id: string }[]>()
  for (const a of live) {
    const base = normaliseAssetName(a.name ?? '')
    const key = base ? `${kindOf(null, a.media_type)}:${base}` : ''
    if (!key) continue
    const bucket = byName.get(key)
    if (bucket) bucket.push(a as { id: string; drive_file_id: string })
    else byName.set(key, [a as { id: string; drive_file_id: string }])
  }

  const skipped: string[] = []
  const asNewAd: typeof imageFiles = []
  const asRevision: { file: (typeof imageFiles)[number]; assetId: string }[] = []
  const claimed = new Set<string>()

  for (const f of imageFiles) {
    if (knownIds.has(f.id)) continue                      // already a row; the upsert refreshes it
    const candidates = byName.get(`${kindOf(f.mimeType)}:${normaliseAssetName(f.name)}`) ?? []
    if (candidates.length === 0) { asNewAd.push(f); continue }
    if (candidates.length > 1) {
      // The project already holds two creatives with that name, so there is no
      // way to know which one this fixes. Never guess — a wrong attach buries a
      // client's approved version under someone else's edit.
      skipped.push(`${f.name}: matches ${candidates.length} existing creatives`)
      continue
    }
    const target = candidates[0].id
    if (claimed.has(target)) {
      skipped.push(`${f.name}: another file in this folder already claimed that creative`)
      continue
    }
    claimed.add(target)
    asRevision.push({ file: f, assetId: target })
  }

  // A creative whose file was re-uploaded under the same name is NOT gone: its
  // fix is attached below as a revision. Hiding it would retire the ad an
  // editor had just re-exported.
  toHide = toHide.filter(a => !claimed.has(a.id))

  // Upsert BEFORE hiding. If this fails the project still has everything it had.
  // Revision files are excluded — they must not become rows of their own.
  const revisionIds = new Set(asRevision.map(r => r.file.id))
  const { error } = await supabase
    .from('creative_assets')
    .upsert(
      imageFiles.filter(f => !revisionIds.has(f.id)).map((f, i) => ({
        project_id: projectId,
        drive_file_id: f.id,
        name: f.name,
        // &v= is a cache-buster, not something Drive reads. Replacing a file's
        // contents in Drive keeps the same file ID, so without it Google's CDN
        // serves the old render and the editor sees their fix ignored. Keyed on
        // modifiedTime so the URL only changes when the file actually does.
        thumbnail_url: driveThumb(f.id, 600, f.modifiedTime),
        sort_order: i,
        media_type: isVideoMime(f.mimeType) ? 'video' : 'image',
      })),
      { onConflict: 'project_id,drive_file_id', ignoreDuplicates: false }
    )

  if (error) throw new Error(error.message)

  // Video ORIGINALS that need copying into our storage: new ones, and any whose
  // Drive file was replaced in place (same id, newer modifiedTime). Clients
  // cannot sign in to Drive, so a video only plays once it has its own copy.
  let videosQueued = 0
  const byDriveId = new Map((existing ?? []).map(a => [a.drive_file_id, a]))
  for (const f of imageFiles) {
    if (!isVideoMime(f.mimeType) || revisionIds.has(f.id)) continue
    const key = videoKey(f)
    const prior = byDriveId.get(f.id)
    if (prior && hasCopy(prior.video_url, key)) continue
    if (prior && (prior.video_status === 'pending' || prior.video_status === 'importing')) { videosQueued++; continue }
    const { error: qErr } = await supabase.from('creative_assets')
      .update({ video_status: 'pending', video_source_id: key, video_error: null })
      .eq('project_id', projectId).eq('drive_file_id', f.id)
    if (qErr) skipped.push(`${f.name}: ${qErr.message}`)
    else videosQueued++
  }

  // Only now that the new set is safely in: retire what the folder no longer
  // holds. Still a soft hide — the row keeps its comments, revisions and
  // publish history, and Blocker 2's fix means the un-hide list can see it.
  if (toHide.length > 0) {
    const { error: hideErr } = await supabase
      .from('creative_assets')
      .update({ is_hidden: true })
      .in('id', toHide.map(a => a.id))
    if (hideErr) console.error('[syncDriveImages] hide failed:', hideErr.message)
  }

  // And only now record the folder, so a link that could not be read is never
  // left behind as if it had worked.
  const { error: urlErr } = await supabase
    .from('projects').update({ drive_folder_url: folderUrl }).eq('id', projectId)
  if (urlErr) console.error('[syncDriveImages] folder url not saved:', urlErr.message)

  // New creatives start INTERNAL-ONLY — they only reach the client once
  // explicitly published. (Only touch genuinely new ones, so re-syncing never
  // un-publishes anything already live with the client.)
  const existingIds = new Set((existing ?? []).map(a => a.drive_file_id))
  const newIds = driveFileIds.filter(id => !existingIds.has(id))
  if (newIds.length > 0) {
    await supabase
      .from('creative_assets')
      .update({ client_visible: false })
      .eq('project_id', projectId)
      .in('drive_file_id', newIds)
  }

  // Attach the fixes to the creatives they belong to. The revision points at the
  // Drive file rather than a copy in our storage — the ORIGINAL already renders
  // from Drive, so this is the same dependency, and it avoids pulling every
  // revised image through the server on each sync.
  let revised = 0
  if (asRevision.length > 0) {
    const { recordAssetRevision } = await import('@/lib/revisions')
    const byId = new Map((existing ?? []).map(a => [a.id, a]))
    for (const { file, assetId } of asRevision) {
      const prior = byId.get(assetId)

      // A re-uploaded VIDEO cannot be linked like a picture — Drive's thumbnail
      // URL is a still frame. It is queued for copying instead, and the
      // importer records the revision once the copy plays from our storage.
      if (isVideoMime(file.mimeType)) {
        const key = videoKey(file)
        if (hasCopy(prior?.revision_url, key)) continue
        if (prior?.video_status === 'pending' || prior?.video_status === 'importing') { videosQueued++; continue }
        const { error: qErr } = await supabase.from('creative_assets')
          .update({ video_status: 'pending', video_source_id: key, video_error: null })
          .eq('id', assetId)
        if (qErr) skipped.push(`${file.name}: ${qErr.message}`)
        else { videosQueued++; revised++ }
        continue
      }

      const url = driveThumb(file.id, 2048, file.modifiedTime)

      // A Drive revision file never becomes a creative_assets row, so it is
      // still unrecognised on the NEXT sync and matches this same asset again.
      // Without this guard a second sync — even one where nothing changed —
      // wrote another identical revision row and re-published, silently undoing
      // any "Show client this" an editor had set in between. The URL carries a
      // &v= stamp from modifiedTime, so an actually-edited file still gets
      // through with a different URL.
      if (prior?.revision_url === url) continue

      // published_url advances with the revision. Holding it back until
      // someone pressed "send" is exactly what left a client sitting on an ad
      // the editor had already fixed (Bather US, 27 Aug).
      //
      // client_visible is deliberately NOT touched. This decides WHICH version
      // a client sees, never WHETHER they see it — so nothing reaches anyone
      // who was not already being shown this ad. To pin an older version
      // anyway, use "Show client this" on the version row — and note that
      // pin only holds until the NEXT genuine revision of that ad.
      const patch: Record<string, unknown> = {
        revision_url: url,
        published_url: url,
        revision_created_at: new Date().toISOString(),
      }
      // The client signed off on the OLD picture. Moving the image out from
      // under a recorded approval would leave a green "✓ Approved" beside a
      // file they have never seen — and the approved-only zip would ship it to
      // a media buyer. Send it back for re-approval instead.
      if (prior?.status === 'approved') patch.status = 'pending'

      const { error: revErr } = await supabase
        .from('creative_assets')
        .update(patch)
        .eq('id', assetId)
      if (revErr) { skipped.push(`${file.name}: ${revErr.message}`); continue }
      await recordAssetRevision(supabase, {
        assetId, imageUrl: url, prompt: null, createdBy: 'Drive sync',
      })
      revised++
    }
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/preview/project/${projectId}`)
  return {
    total: imageFiles.length,
    added: asNewAd.length,
    revised,
    updated: imageFiles.length - asNewAd.length - asRevision.length,
    hidden: toHide.length,
    skipped,
    videosQueued,
  }
}

function describePosition(x: number, y: number): string {
  const h = x < 33 ? 'left' : x < 66 ? 'center' : 'right'
  const v = y < 25 ? 'top' : y < 75 ? 'middle' : 'bottom'
  return `${v}-${h}`
}

// A comment is actionable if it reads like a change request, not a pure
// question or note. (v1 heuristic — can be upgraded to an LLM classifier.)
function isActionableComment(content: string | null): boolean {
  const t = (content || '').trim()
  if (!t) return false
  const isQuestion = t.endsWith('?') &&
    /^(is|are|was|were|do|does|did|can|could|should|would|will|why|what|how|when|where|who|which)\b/i.test(t)
  return !isQuestion
}

function buildRevisionPrompt(comments: Array<{
  author_name: string; content: string; pin_x: number | null; pin_y: number | null
}>): string {
  const pinned = comments.filter(c => c.pin_x != null)
  const general = comments.filter(c => c.pin_x == null)
  const lines = [
    'Edit this marketing creative image. Apply the following reviewer-requested changes while maintaining the overall design style, brand colors, layout, and composition.',
    '',
    'REQUESTED CHANGES:',
  ]
  pinned.forEach((c, i) => {
    const pos = describePosition(c.pin_x!, c.pin_y!)
    lines.push(`${i + 1}. [${pos} area — from ${c.author_name}]: ${c.content}`)
  })
  general.forEach((c, i) => {
    lines.push(`${pinned.length + i + 1}. [General — from ${c.author_name}]: ${c.content}`)
  })
  lines.push('', 'Maintain brand identity and only make the specific changes listed above.')
  return lines.join('\n')
}

export async function applyAiEdits(
  assetId: string,
  projectId: string,
  brandId: string,
  quality: 'low' | 'medium' | 'high' = 'low'
): Promise<{ revisionUrl: string; prompt: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const openaiKey = process.env.OPENAI_API_KEY
  if (!openaiKey) throw new Error('OPENAI_API_KEY is not set — add it in Vercel → Settings → Environment Variables.')

  // Fetch asset
  const { data: asset } = await supabase
    .from('creative_assets')
    .select('*')
    .eq('id', assetId)
    .single()
  if (!asset) throw new Error('Asset not found.')

  // Open feedback only. Resolved comments were being fed back into the prompt,
  // so ticking something off did not stop the next revision from redoing it —
  // and on an ad reviewed more than once, old handled notes kept re-applying
  // over the newer ones.
  const { data: comments } = await supabase
    .from('project_comments')
    .select('author_name, content, pin_x, pin_y')
    .eq('asset_id', assetId)
    .is('resolved_at', null)
    .order('created_at')

  if (!comments || comments.length === 0) {
    throw new Error('No open feedback on this image. Add reviewer feedback — or un-resolve a comment — before generating a revision.')
  }

  // Only feed actionable change requests to the model — skip pure questions /
  // notes (e.g. "Is this a real review?") so they don't corrupt the revision.
  const actionable = comments.filter(c => isActionableComment(c.content))
  if (actionable.length === 0) {
    throw new Error('No actionable edit requests found — the comments read like questions or notes, not change requests.')
  }

  const prompt = buildRevisionPrompt(actionable)

  // Edit the version that is actually current, not always the Drive original.
  //
  // This used to fetch the Drive file unconditionally. If an editor had fixed
  // the ad by hand and uploaded it, generating an AI revision silently threw
  // that fix away and edited the untouched original instead — no error, and
  // nothing on screen said the hand-edit had been discarded.
  const editingRevision = !!asset.revision_url
  const sourceUrl = asset.revision_url
    ?? `https://drive.google.com/uc?export=download&id=${asset.drive_file_id}`
  const imageRes = await fetch(sourceUrl, { redirect: 'follow' })
  if (!imageRes.ok) {
    throw new Error(
      editingRevision
        ? `Failed to download the current revision (HTTP ${imageRes.status}).`
        : `Failed to download image from Drive (HTTP ${imageRes.status}). Make sure the file is publicly shared.`,
    )
  }

  const imageBuffer = Buffer.from(await imageRes.arrayBuffer())

  // Build the edit request
  const { default: OpenAI, toFile } = await import('openai')
  const openai = new OpenAI({ apiKey: openaiKey })
  const imageFile = await toFile(imageBuffer, 'creative.jpg', { type: 'image/jpeg' })

  const response = await (openai.images as unknown as {
    edit: (params: unknown) => Promise<{ data: Array<{ b64_json?: string }> }>
  }).edit({
    model: 'gpt-image-2',
    image: imageFile,
    prompt,
    n: 1,
    size: 'auto',
    quality,
  })

  const b64 = response.data[0]?.b64_json
  if (!b64) throw new Error('OpenAI returned no image data. Try again.')

  // Upload revision to Supabase storage
  const revisionBuffer = Buffer.from(b64, 'base64')
  const revisionPath = `revisions/${assetId}-${Date.now()}.png`
  const { error: uploadError } = await supabase.storage
    .from('project-images')
    .upload(revisionPath, revisionBuffer, { contentType: 'image/png', upsert: true })
  if (uploadError) throw new Error(`Storage upload failed: ${uploadError.message}`)

  const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(revisionPath)

  // Persist revision on asset
  await supabase
    .from('creative_assets')
    .update({ revision_url: publicUrl, revision_prompt: prompt, revision_created_at: new Date().toISOString() })
    .eq('id', assetId)

  // …and append it to the asset's edit history so the panel can label this
  // "Edit N" and link back through the earlier versions.
  const { recordAssetRevision } = await import('@/lib/revisions')
  await recordAssetRevision(supabase, {
    assetId,
    imageUrl: publicUrl,
    prompt,
    createdBy: user.email ?? null,
  })

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  return { revisionUrl: publicUrl, prompt }
}

// Team action (authenticated): publish the CURRENT revision to the client.
// Freezes published_url to whatever revision exists now — so later edits (which
// update revision_url) don't reach the client until you publish again.
export async function approveAndPublishRevision(assetId: string, projectId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: asset } = await supabase
    .from('creative_assets')
    .select('revision_url')
    .eq('id', assetId)
    .single()

  // Publish to client = make it client-visible + freeze the published image to
  // the current revision (or the original, if there's no revision — publish as-is).
  // Do NOT touch status: "approved" is the CLIENT's action on the review link.
  const update: { client_visible: boolean; published_url?: string } = {
    client_visible: true,
  }
  if (asset?.revision_url) update.published_url = asset.revision_url

  const { error } = await supabase
    .from('creative_assets')
    .update(update)
    .eq('id', assetId)
  if (error) throw new Error(error.message)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/review`, 'layout')
}

/**
 * Bulk "Publish to client" — same semantics as approveAndPublishRevision but for
 * many assets at once. For each: client_visible=true and published_url frozen to
 * its current revision (or left as-is/original if no revision). Never touches
 * `status` — client approval stays the client's action. Returns the count published.
 *
 * If `assetIds` is omitted, publishes every not-yet-visible asset on the project
 * (the "publish all internal" path).
 */
export async function publishAssets(
  projectId: string,
  brandId: string,
  assetIds?: string[]
): Promise<number> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  let query = supabase
    .from('creative_assets')
    .select('id, revision_url, client_visible, published_url')
    .eq('project_id', projectId)
    .eq('is_hidden', false)
  if (assetIds && assetIds.length > 0) {
    query = query.in('id', assetIds)
  } else {
    // "Publish all internal": only those not already live on the client.
    query = query.eq('client_visible', false)
  }

  const { data: rows, error: selErr } = await query
  if (selErr) throw new Error(selErr.message)

  // Two update shapes: rows without a revision_url just flip client_visible;
  // rows with a revision_url also copy it into published_url. Batch the first
  // group into one query; parallelize the second because published_url differs
  // per row.
  const rowsList = rows ?? []
  const plainIds = rowsList.filter(r => !r.revision_url).map(r => r.id)
  const withRevision = rowsList.filter(r => r.revision_url)

  let published = 0

  if (plainIds.length > 0) {
    const { error } = await supabase
      .from('creative_assets')
      .update({ client_visible: true })
      .in('id', plainIds)
    if (error) console.error('[publishAssets] batch update failed:', error.message)
    else published += plainIds.length
  }

  if (withRevision.length > 0) {
    const results = await Promise.all(withRevision.map(row =>
      supabase
        .from('creative_assets')
        .update({ client_visible: true, published_url: row.revision_url })
        .eq('id', row.id)
        .then(({ error }) => ({ id: row.id, error }))
    ))
    for (const r of results) {
      if (r.error) console.error(`[publishAssets] failed for ${r.id}:`, r.error.message)
      else published += 1
    }
  }

  // Publishing puts creatives in front of the client — a sent_to_client signal
  // for the creative track, additional to the client_review stage transition.
  if (published > 0) {
    await logEvents([{
      event_type: 'sent_to_client',
      card_id: projectId,
      brand_id: brandId,
      track: 'creative',
      ...actorFromUser(user),
      payload: { via: 'publish_assets', published_count: published },
    }])
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  revalidatePath(`/review`, 'layout')
  return published
}

// The inverse of publishAssets: pull every creative back off the client review
// link. Nothing is destroyed — the assets, their revisions and their pinned
// comments all stay put, and publishing again restores them. Only the
// client_visible flag moves, so `published_url` is left alone as the record of
// what the client last saw.
// Per-asset client visibility. The bulk unpublish already existed; this is the
// missing single-asset OFF switch.
//
// Deliberately NOT is_hidden: that flag is owned by the Drive sync (it soft-hides
// anything that leaves the root folder), so a value set by hand there can be
// flipped back by a routine sync — and it also hides the asset from our own
// editors. client_visible is the client-facing flag and nothing else writes it.
// Upload a revised creative straight onto the asset it replaces.
//
// This is the answer to "where does the fixed file go". Today editors put
// revisions in a Drive subfolder, which breaks the sync twice over: it only
// reads the root folder, and it soft-hides anything that left it. Worse, a new
// Drive file gets a new drive_file_id and lands as a SEPARATE asset, orphaned
// from the comments and status on the one it was meant to replace.
//
// Uploading here writes the same fields an AI edit writes, so the revision
// attaches to the existing asset and shows up as the next Edit in its history.
// Drive stays the pristine v1 source and nothing has to move inside it.
// Make ONE specific version the thing the client sees.
//
// Replaces the old "Push to client" button, which always published whatever the
// latest internal edit happened to be and showed you neither what you were
// replacing nor what they had been looking at. Selecting a version directly is
// unambiguous, and it also buys rollback for free: if Edit 3 was worse, point
// the client back at Edit 1 without deleting anything.
//
// Pass null for imageUrl to publish the ORIGINAL Drive image.
// Push every client-approved creative into an "Approved" subfolder of the
// project's Drive folder, so media buyers have one link with only the finals.
//
// Manual, not automatic on approval: approvals get reversed and clients change
// their minds, and a folder that rewrites itself on every status flip is one
// nobody can trust. One deliberate action, and the folder means "considered
// handoff" rather than "live feed".
//
// Safe against the sync: listDriveFolder is non-recursive ('folderId' in
// parents), so files placed in this subfolder are never pulled back in as new
// assets. Uploads overwrite by filename, so pushing twice refreshes rather than
// accumulating "file (1).png".
// NOT WIRED TO ANY UI. Service accounts have no storage quota of their own, so
// uploading into a normal My Drive folder fails with "Service Accounts do not
// have storage quota" — folders work (they cost no quota), file bytes do not.
// Kept because it becomes a one-line re-enable if domain-wide delegation is ever
// configured (add `subject: <a real user>` to the JWT in lib/drive.ts). Until
// then the Download-approved zip is the handoff to media buyers.
export async function pushApprovedToDrive(
  projectId: string,
  brandId: string,
): Promise<{ ok: true; pushed: number; replaced: number; folderId: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { hasDriveServiceAccount, extractDriveFolderId, ensureSubfolder, uploadFileToDriveFolder } =
    await import('@/lib/drive')

  // Creating a folder and uploading are writes — the API-key fallback can't do either.
  if (!hasDriveServiceAccount()) {
    return { ok: false, error: 'Pushing to Drive needs the service account (GOOGLE_DRIVE_SA_KEY). An API key can only read.' }
  }

  const { data: project } = await supabase
    .from('projects')
    .select('drive_folder_url')
    .eq('id', projectId)
    .single()
  if (!project?.drive_folder_url) {
    return { ok: false, error: 'This project has no Drive folder linked yet.' }
  }

  const { data: assets } = await supabase
    .from('creative_assets')
    .select('id, name, drive_file_id, published_url, status, is_hidden')
    .eq('project_id', projectId)
    .eq('is_hidden', false)
    .eq('status', 'approved')

  const approved = assets ?? []
  if (approved.length === 0) return { ok: false, error: 'Nothing is client-approved on this project yet.' }

  try {
    const parentId = extractDriveFolderId(project.drive_folder_url)
    const folderId = await ensureSubfolder(parentId, 'Approved')

    let pushed = 0, replaced = 0
    for (const a of approved) {
      // The approved file is the PUBLISHED version — what the client actually
      // signed off. Falls back to the Drive original when nothing was published.
      const src = a.published_url
        ?? `https://drive.google.com/uc?export=download&id=${a.drive_file_id}`
      const res = await fetch(src, { redirect: 'follow' })
      if (!res.ok) continue
      const bytes = Buffer.from(await res.arrayBuffer())
      const name = a.name ?? `${a.id}.png`
      const mime = res.headers.get('content-type')?.startsWith('image/')
        ? res.headers.get('content-type')!
        : 'image/png'
      const out = await uploadFileToDriveFolder(folderId, name, bytes, mime)
      pushed++
      if (out.replaced) replaced++
    }

    revalidatePath(`/brands/${brandId}/projects/${projectId}`)
    revalidatePath(`/preview/project/${projectId}`)
    return { ok: true, pushed, replaced, folderId }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Drive push failed.' }
  }
}

export async function setClientVersion(
  assetId: string,
  imageUrl: string | null,
  projectId: string,
  brandId: string,
): Promise<void> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Choosing a version implies the client should be able to see it. The
  // separate visibility switch stays the way to take it back off the link.
  const { error } = await supabase
    .from('creative_assets')
    .update({ published_url: imageUrl, client_visible: true })
    .eq('id', assetId)
  if (error) throw new Error(`Failed to publish that version: ${error.message}`)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/preview/project/${projectId}`)
}

export async function uploadAssetRevision(
  formData: FormData,
): Promise<{ ok: true; revisionNumber: number | null } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const file = formData.get('file') as File | null
  const assetId = formData.get('asset_id') as string
  const projectId = formData.get('project_id') as string
  const brandId = formData.get('brand_id') as string
  if (!file || !assetId) return { ok: false, error: 'Missing file or asset.' }
  if (!file.type.startsWith('image/')) return { ok: false, error: 'That is not an image file.' }

  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    // Same path shape the AI editor uses, so both kinds of revision live together.
    const path = `revisions/${assetId}-${Date.now()}.png`
    const { error: upErr } = await supabase.storage
      .from('project-images')
      .upload(path, buffer, { contentType: file.type || 'image/png', upsert: false, cacheControl: '31536000' })
    if (upErr) return { ok: false, error: `Upload failed: ${upErr.message}` }

    const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(path)

    // published_url advances with the revision. Holding it back until
    // someone pressed "send" is exactly what left a client sitting on an ad
    // the editor had already fixed (Bather US, 27 Aug).
    //
    // client_visible is deliberately NOT touched. This decides WHICH version
    // a client sees, never WHETHER they see it — so nothing reaches anyone
    // who was not already being shown this ad. To pin an older version
    // anyway, use "Show client this" on the version row.
    const { data: priorRow } = await supabase
      .from('creative_assets').select('status').eq('id', assetId).single()

      // The client signed off on the OLD picture. Moving the image out from
    // under a recorded approval would leave a green "✓ Approved" beside a
    // file they have never seen, and the approved-only zip would ship it to
    // a media buyer. Send it back for re-approval instead.
    const patch: Record<string, unknown> = {
      revision_url: publicUrl,
      published_url: publicUrl,
      revision_created_at: new Date().toISOString(),
    }
    if ((priorRow as { status?: string } | null)?.status === 'approved') patch.status = 'pending'

    const { error } = await supabase
      .from('creative_assets')
      .update(patch)
      .eq('id', assetId)
    if (error) return { ok: false, error: `Failed to attach revision: ${error.message}` }

    const { recordAssetRevision } = await import('@/lib/revisions')
    const revisionNumber = await recordAssetRevision(supabase, {
      assetId,
      imageUrl: publicUrl,
      prompt: null,
      createdBy: user.email ?? null,
    })

    revalidatePath(`/brands/${brandId}/projects/${projectId}`)
    revalidatePath(`/preview/project/${projectId}`)
    return { ok: true, revisionNumber }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Upload failed.' }
  }
}

export async function setAssetClientVisible(
  assetId: string,
  visible: boolean,
  projectId: string,
  brandId: string,
): Promise<void> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // published_url is NOT touched here, in either direction.
  //
  // It used to default to revision_url when turning visibility on and
  // published_url was null. But null means two different things — "no version has
  // ever been chosen" AND "the Original was chosen", because publishing the
  // Original writes null. So an editor who deliberately published the Original,
  // hid the ad, then unhid it, silently moved the client onto the latest edit.
  //
  // The version stack is the explicit control for which version the client sees.
  // This switch answers only whether they see it at all.
  const { error } = await supabase
    .from('creative_assets')
    .update({ client_visible: visible })
    .eq('id', assetId)
  if (error) throw new Error(`Failed to update visibility: ${error.message}`)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/preview/project/${projectId}`)
}

export async function unpublishAllAssets(
  projectId: string,
  brandId: string
): Promise<number> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: rows, error: selErr } = await supabase
    .from('creative_assets')
    .select('id')
    .eq('project_id', projectId)
    .eq('client_visible', true)
  if (selErr) throw new Error(selErr.message)

  const ids = (rows ?? []).map(r => r.id)
  if (ids.length === 0) return 0

  const { error } = await supabase
    .from('creative_assets')
    .update({ client_visible: false })
    .in('id', ids)
  if (error) throw new Error(error.message)

  // No pipeline event: `event_type` is CHECK-constrained to the five pipeline
  // milestones, and pulling creatives back is a correction rather than a
  // milestone. Adding a type here would mean a migration for no timeline value.

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  revalidatePath(`/review`, 'layout')
  return ids.length
}

// Internal helper: move a single asset's Drive file into the project's Delete
// subfolder and set is_hidden=true. Does NOT do auth — callers gate access.
// Throws on Drive failure; callers decide whether to swallow that error.
// Callers batching over many assets should pass `driveFolderUrl` to avoid
// re-fetching the project row per asset.
async function _archiveAssetCore(
  supabase: Awaited<ReturnType<typeof createClient>>,
  assetId: string,
  projectId: string,
  driveFolderUrl?: string
): Promise<void> {
  const { data: asset } = await supabase
    .from('creative_assets')
    .select('drive_file_id')
    .eq('id', assetId)
    .eq('project_id', projectId)
    .single()
  if (!asset) throw new Error('Asset not found.')

  let folderUrl = driveFolderUrl
  if (!folderUrl) {
    const { data: project } = await supabase
      .from('projects')
      .select('drive_folder_url')
      .eq('id', projectId)
      .single()
    folderUrl = project?.drive_folder_url
  }
  if (!folderUrl) {
    throw new Error('Project has no Drive folder configured — cannot move file to Delete.')
  }

  const parentFolderId = extractDriveFolderId(folderUrl)
  const deleteFolderId = await ensureDeleteSubfolder(parentFolderId)
  await moveDriveFile(asset.drive_file_id, parentFolderId, deleteFolderId)

  await supabase
    .from('creative_assets')
    .update({ is_hidden: true })
    .eq('id', assetId)
}

// Internal helper: restore an asset from Delete back to the project's root
// Drive folder, and set is_hidden=false.
async function _restoreAssetCore(
  supabase: Awaited<ReturnType<typeof createClient>>,
  assetId: string,
  projectId: string
): Promise<void> {
  const { data: asset } = await supabase
    .from('creative_assets')
    .select('drive_file_id')
    .eq('id', assetId)
    .eq('project_id', projectId)
    .single()
  if (!asset) throw new Error('Asset not found.')

  const { data: project } = await supabase
    .from('projects')
    .select('drive_folder_url')
    .eq('id', projectId)
    .single()
  if (!project?.drive_folder_url) {
    throw new Error('Project has no Drive folder configured — cannot restore file.')
  }

  const parentFolderId = extractDriveFolderId(project.drive_folder_url)
  const deleteFolderId = await ensureDeleteSubfolder(parentFolderId)
  // Reverse the move: from Delete → back to root.
  await moveDriveFile(asset.drive_file_id, deleteFolderId, parentFolderId)

  await supabase
    .from('creative_assets')
    .update({ is_hidden: false })
    .eq('id', assetId)
}

/**
 * Move a creative's Drive file into the project's "Delete" subfolder and
 * soft-hide it in the CRM. Authed; gated by canEdit.
 */
export async function archiveAssetToDeleteFolder(
  assetId: string,
  projectId: string,
  brandId: string
): Promise<void> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  await _archiveAssetCore(supabase, assetId, projectId)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  revalidatePath('/review', 'layout')
}

/**
 * Batch-purge stale assets (is_hidden=true OR status='rejected') by moving
 * each to the project's Delete subfolder. Idempotent: already-moved files
 * are skipped. Authed.
 *
 * If `assetIds` is provided, only those IDs are touched. Otherwise every
 * stale asset on the project is purged.
 *
 * Returns the count of assets the action processed (i.e. for which the
 * Drive move + hide succeeded). Failed assets are logged but do not abort
 * the batch.
 */
export async function purgeStaleAssets(
  projectId: string,
  brandId: string,
  assetIds?: string[]
): Promise<number> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  let query = supabase
    .from('creative_assets')
    .select('id, is_hidden, status, internal_status')
    .eq('project_id', projectId)

  if (assetIds && assetIds.length > 0) {
    query = query.in('id', assetIds)
  }

  const { data: rows, error } = await query
  if (error) throw new Error(error.message)

  const targets = (rows ?? []).filter(a =>
    assetIds && assetIds.length > 0 ? true : a.is_hidden || a.status === 'rejected' || a.internal_status === 'rejected'
  )

  // Fetch the project's drive folder once and pass it into each archive call,
  // instead of re-fetching per asset (was 2N+1 queries).
  let driveFolderUrl: string | undefined
  if (targets.length > 0) {
    const { data: project } = await supabase
      .from('projects')
      .select('drive_folder_url')
      .eq('id', projectId)
      .single()
    driveFolderUrl = project?.drive_folder_url ?? undefined
    if (!driveFolderUrl) {
      throw new Error('Project has no Drive folder configured — cannot move files to Delete.')
    }
  }

  let purged = 0
  for (const row of targets) {
    try {
      await _archiveAssetCore(supabase, row.id, projectId, driveFolderUrl)
      purged += 1
    } catch (err) {
      console.error(`[purgeStaleAssets] failed for asset ${row.id}:`, err)
    }
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  revalidatePath('/review', 'layout')
  return purged
}

// Called from public review page via share token.
//
// This union deliberately stays at four values while internal_status carries
// five. 'revised' means "an editor uploaded the fix" — it is a statement about
// our own work, and anyone holding the review link must not be able to make it.
export async function updateAssetStatus(token: string, assetId: string, status: 'pending' | 'approved' | 'needs_revision' | 'rejected') {
  // Anonymous client review action — write via the service role (the
  // share_token is the authorization). The anon client is blocked by RLS, so
  // the status change would silently not persist and revert on refresh.
  const supabase = createServiceClient()

  // Verify the asset belongs to this token's project
  const { data: project } = await supabase
    .from('projects')
    .select(FEEDBACK_PROJECT_COLS)
    .eq('share_token', token)
    .single()
  if (!project) throw new Error('Invalid review link.')

  const { data: asset, error } = await supabase
    .from('creative_assets')
    .update({ status })
    .eq('id', assetId)
    .eq('project_id', project.id)
    .select('name')
    .single()

  if (error) throw new Error(error.message)

  // A revision request / rejection is client feedback the creative editor must
  // act on → notify them and move the creatives track into Revisions. Approving
  // or clearing a single asset does not (whole-track approval is a separate
  // action via approveProject).
  if (status === 'needs_revision' || status === 'rejected') {
    const label = (asset as { name?: string | null } | null)?.name?.trim() || 'a creative'
    await emitClientFeedback(supabase, {
      project: project as FeedbackProject,
      track: 'creative',
      kind: 'revision',
      authorName: 'The client',
      title: status === 'rejected' ? `Client rejected ${label}` : `Client requested a revision on ${label}`,
      body: status === 'rejected' ? 'Concept rejected on the review link.' : 'Revision requested on the review link.',
      advance: true,
    })
  }

  // Side-effect: keep the Drive layout in sync with the client's decision.
  //   - reject → move file to Delete/ + soft-hide (best-effort).
  //   - un-reject (back to pending) → move it back + un-hide (best-effort).
  // Drive failures (no SA configured yet, no drive_folder_url on project, etc.)
  // are swallowed so the status update itself always succeeds — the team can
  // run the manual "Purge stale" button later.
  if (hasDriveServiceAccount()) {
    try {
      if (status === 'rejected') {
        await _archiveAssetCore(supabase, assetId, project.id)
      } else if (status === 'pending') {
        // Only attempt restore if it was previously archived.
        const { data: a } = await supabase
          .from('creative_assets')
          .select('is_hidden')
          .eq('id', assetId)
          .single()
        if (a?.is_hidden) {
          await _restoreAssetCore(supabase, assetId, project.id)
        }
      }
    } catch (err) {
      console.error('[updateAssetStatus] Drive sync failed (status update kept):', err)
    }
  }

  revalidatePath(`/review/${token}`)
}

// Authed internal version — accepts the wider status union (incl. 'rejected')
// and revalidates BOTH the internal project page and the client review surface
// (the client should see status changes the team makes from the internal page).
export async function updateAssetStatusInternal(
  assetId: string,
  projectId: string,
  brandId: string,
  status: 'pending' | 'approved' | 'needs_revision' | 'rejected' | 'revised'
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // INTERNAL QC writes its OWN column — never the client-facing `status`. An
  // internal verdict must not show up as the CLIENT's verdict on their link.
  const patch: Record<string, unknown> = { internal_status: status }

  // Approving internally now also puts the ad in front of the client.
  //
  // The two were separate steps and the second one kept not happening: 102
  // finished creatives across four projects were internally approved and
  // invisible to the client, and three projects reached client review with an
  // empty link. "Approved" plainly means "the client should see this".
  //
  // Publishing follows the same rule as publishAssets: an ad with an uploaded
  // edit publishes that edit; an ad without one just becomes visible and the
  // client sees the Drive original.
  //
  // Deliberately ONE-WAY. Un-approving does NOT hide it again — by then the
  // client may already be looking at it and commenting, and yanking an ad out
  // from under them is a decision someone should make on purpose. The
  // "Visible to client" switch stays the way to take it back off.
  if (status === 'approved') {
    const { data: cur } = await supabase
      .from('creative_assets')
      .select('revision_url, client_visible, is_hidden')
      .eq('id', assetId)
      .single()
    const row = cur as { revision_url: string | null; client_visible: boolean | null; is_hidden: boolean | null } | null
    // A hidden asset stays hidden. It was archived for a reason and the client
    // link filters it out anyway, so publishing it would be a lie in the UI.
    if (row && !row.is_hidden) {
      patch.client_visible = true
      if (row.revision_url) patch.published_url = row.revision_url
    }
  }

  const { error } = await supabase
    .from('creative_assets')
    .update(patch)
    .eq('id', assetId)
    .eq('project_id', projectId)

  if (error) throw new Error(error.message)

  // Mirror the client-side reject behaviour from updateAssetStatus: keep Drive
  // in sync best-effort. Internal users get the same auto-archive on reject.
  if (hasDriveServiceAccount()) {
    try {
      if (status === 'rejected') {
        await _archiveAssetCore(supabase, assetId, projectId)
      } else if (status === 'pending' || status === 'revised') {
        // Any verdict that is not "rejected" has to be able to bring the ad
        // back. Restoring on 'pending' alone meant flipping a rejected ad
        // straight to 'revised' left it archived in Drive and is_hidden — off
        // this workspace, off the client link, with no way back from here.
        const { data: a } = await supabase
          .from('creative_assets')
          .select('is_hidden')
          .eq('id', assetId)
          .single()
        if (a?.is_hidden) {
          await _restoreAssetCore(supabase, assetId, projectId)
        }
      }
    } catch (err) {
      console.error('[updateAssetStatusInternal] Drive sync failed (status update kept):', err)
    }
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  // Client review link revalidate (token unknown here — invalidate the segment).
  revalidatePath('/review', 'layout')
}

// Authed: post a comment from the internal review page. Always tagged
// audience='internal' so the client never sees it on their review link, and
// (importantly) so `applyAiEdits` can be scoped to internal-only feedback later.
export async function addInternalAssetComment(input: {
  projectId: string
  brandId: string
  assetId: string
  content: string
  displayName: string
  pin_x?: number
  pin_y?: number
}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const name = input.displayName.trim() || user.email?.split('@')[0] || 'Team'

  const { error } = await supabase.from('project_comments').insert({
    project_id: input.projectId,
    author_name: name,
    // The name is for display. This is the only thing that can prove, later,
    // that the person asking to edit this note is the person who wrote it.
    author_id: user.id,
    content: input.content.trim(),
    track: 'image',
    asset_id: input.assetId,
    pin_x: input.pin_x ?? null,
    pin_y: input.pin_y ?? null,
    section_tag: null,
    audience: 'internal',
  })
  if (error) throw new Error(error.message)

  revalidatePath(`/brands/${input.brandId}/projects/${input.projectId}`)
  revalidatePath(`/brands/${input.brandId}/projects/${input.projectId}/internal-review`)
}

// Upload a reference image (used by "Ask Claude to edit") into Supabase storage.
// Returns the storage path (used as a handle by applyDirectPrompt) and a public URL.
export async function uploadInternalReference(formData: FormData): Promise<{ storagePath: string; publicUrl: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const file = formData.get('file') as File | null
  const assetId = (formData.get('asset_id') as string) || 'unknown'
  if (!file) throw new Error('No file provided.')

  const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png'
  const slug = file.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'ref'
  const path = `internal-references/${assetId}-${Date.now()}-${slug}.${ext}`

  const buffer = Buffer.from(await file.arrayBuffer())
  const { error: uploadError } = await supabase.storage
    .from('project-images')
    .upload(path, buffer, { contentType: file.type || 'image/png', upsert: false })
  if (uploadError) throw new Error(`Storage upload failed: ${uploadError.message}`)

  const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(path)
  return { storagePath: path, publicUrl }
}

// Apply a freeform, literal prompt to the asset's current image. Parallel to
// applyAiEdits but doesn't compile comments — the operator types the prompt.
//
// Reference-image trade-off (v1): `openai.images.edit` accepts a SINGLE image.
// If exactly one reference image is uploaded, we treat IT as the source (so the
// model sees "edit this reference"). Otherwise we keep the asset's current
// image as the source and append a brief note to the prompt naming how many
// references were uploaded for context. A future upgrade would use gpt-image-2's
// multimodal input directly to pass multiple images.
export async function applyDirectPrompt(input: {
  assetId: string
  projectId: string
  brandId: string
  prompt: string
  quality: 'low' | 'medium' | 'high'
  referenceImagePaths?: string[]
}): Promise<{ revisionUrl: string; prompt: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const openaiKey = process.env.OPENAI_API_KEY
  if (!openaiKey) throw new Error('OPENAI_API_KEY is not set — add it in Vercel → Settings → Environment Variables.')

  const trimmedPrompt = (input.prompt || '').trim()
  if (!trimmedPrompt) throw new Error('Prompt is empty.')

  const { data: asset } = await supabase
    .from('creative_assets')
    .select('*')
    .eq('id', input.assetId)
    .single()
  if (!asset) throw new Error('Asset not found.')

  const refs = input.referenceImagePaths ?? []

  // Decide the source image: current asset's display image (revision_url ??
  // drive original) is the default; if exactly one reference was uploaded, USE
  // that as the source so the model edits it directly. (See trade-off note above.)
  let sourceBuffer: Buffer
  let sourceName = 'creative.jpg'
  let sourceType = 'image/jpeg'

  if (refs.length === 1) {
    const { data: blob, error: dlError } = await supabase.storage.from('project-images').download(refs[0])
    if (dlError || !blob) throw new Error(`Failed to download reference image: ${dlError?.message ?? 'unknown'}`)
    sourceBuffer = Buffer.from(await blob.arrayBuffer())
    sourceName = refs[0].split('/').pop() ?? 'reference.png'
    sourceType = blob.type || 'image/png'
  } else if (asset.revision_url) {
    const res = await fetch(asset.revision_url, { redirect: 'follow' })
    if (!res.ok) throw new Error(`Failed to fetch current revision (HTTP ${res.status}).`)
    sourceBuffer = Buffer.from(await res.arrayBuffer())
    sourceType = res.headers.get('content-type') || 'image/png'
    sourceName = 'revision.png'
  } else {
    const driveUrl = `https://drive.google.com/uc?export=download&id=${asset.drive_file_id}`
    const res = await fetch(driveUrl, { redirect: 'follow' })
    if (!res.ok) throw new Error(`Failed to download image from Drive (HTTP ${res.status}). Make sure the file is publicly shared.`)
    sourceBuffer = Buffer.from(await res.arrayBuffer())
  }

  let finalPrompt = trimmedPrompt
  if (refs.length > 1) {
    finalPrompt = `${trimmedPrompt}\n\n(Reference images uploaded by the team for context: ${refs.length} images. v1 limitation: only the source image is passed to the edit call — describe how to use the references in the prompt above.)`
  }

  const { default: OpenAI, toFile } = await import('openai')
  const openai = new OpenAI({ apiKey: openaiKey })
  const imageFile = await toFile(sourceBuffer, sourceName, { type: sourceType })

  const response = await (openai.images as unknown as {
    edit: (params: unknown) => Promise<{ data: Array<{ b64_json?: string }> }>
  }).edit({
    model: 'gpt-image-2',
    image: imageFile,
    prompt: finalPrompt,
    n: 1,
    size: 'auto',
    quality: input.quality,
  })

  const b64 = response.data[0]?.b64_json
  if (!b64) throw new Error('OpenAI returned no image data. Try again.')

  const revisionBuffer = Buffer.from(b64, 'base64')
  const revisionPath = `revisions/${input.assetId}-${Date.now()}.png`
  const { error: uploadError } = await supabase.storage
    .from('project-images')
    .upload(revisionPath, revisionBuffer, { contentType: 'image/png', upsert: true })
  if (uploadError) throw new Error(`Storage upload failed: ${uploadError.message}`)

  const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(revisionPath)

  await supabase
    .from('creative_assets')
    .update({
      revision_url: publicUrl,
      revision_prompt: finalPrompt,
      revision_created_at: new Date().toISOString(),
    })
    .eq('id', input.assetId)

  const { recordAssetRevision } = await import('@/lib/revisions')
  await recordAssetRevision(supabase, {
    assetId: input.assetId,
    imageUrl: publicUrl,
    prompt: finalPrompt,
    createdBy: user.email ?? null,
  })

  revalidatePath(`/brands/${input.brandId}/projects/${input.projectId}`)
  revalidatePath(`/brands/${input.brandId}/projects/${input.projectId}/internal-review`)
  return { revisionUrl: publicUrl, prompt: finalPrompt }
}

export async function toggleAssetVisibility(assetId: string, isHidden: boolean, projectId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  await supabase
    .from('creative_assets')
    .update({ is_hidden: isHidden })
    .eq('id', assetId)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function approveProject(token: string, track: 'lp' | 'creatives') {
  // Anonymous client on the token-gated review page: the share_token IS the
  // authorization, so this write goes through the service-role client. The
  // anon client would be silently blocked by RLS (0 rows, no error) and the
  // approval would vanish on the next refresh.
  const supabase = createServiceClient()

  const field = track === 'lp' ? 'lp_approved' : 'creatives_approved'

  const { error } = await supabase
    .from('projects')
    .update({ [field]: true })
    .eq('share_token', token)

  if (error) throw new Error(error.message)

  // One lookup feeds both the notification (always) and the event (if enabled).
  // A failed lookup only costs those side-effects — the approval stands.
  try {
    const { data: project } = await supabase
      .from('projects')
      .select(FEEDBACK_PROJECT_COLS)
      .eq('share_token', token)
      .single()
    if (project) {
      const eventTrack: 'lp' | 'creative' = track === 'lp' ? 'lp' : 'creative'
      // Approval is good news, not a to-do: notify the editor but do NOT move
      // the track into Revisions.
      await emitClientFeedback(supabase, {
        project: project as FeedbackProject,
        track: eventTrack,
        kind: 'approval',
        authorName: 'The client',
        title: track === 'lp' ? 'Client approved the landing page' : 'Client approved the creatives',
        body: 'Approved on the review link — ready to ship.',
        advance: false,
      })
      if (eventsEnabled()) {
        await logEvents([{
          event_type: 'client_responded',
          card_id: (project as FeedbackProject).id,
          brand_id: (project as FeedbackProject).brand_id,
          track: eventTrack,
          actor_label: 'client',
          payload: { response_type: 'approved', via: 'review_link' },
        }])
      }
    }
  } catch (err) {
    console.error('[approveProject] notify/event failed:', err)
  }

  revalidatePath(`/review/${token}`)
}

export async function deleteProject(projectId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Brief ids BEFORE the delete: the rows cascade away with the project, and
  // then nothing records that their folders exist. Folders AFTER it, so a read
  // still storing pictures either lands before the sweep or finds its row gone
  // and cleans up itself.
  const { data: briefRows } = await supabase.from('project_briefs').select('id').eq('project_id', projectId)

  const { error: imgErr } = await supabase.from('project_images').delete().eq('project_id', projectId)
  if (imgErr) throw new Error(`Failed to delete project images: ${imgErr.message}`)
  const { error: projErr } = await supabase.from('projects').delete().eq('id', projectId)
  if (projErr) throw new Error(`Failed to delete project: ${projErr.message}`)

  for (const b of (briefRows ?? []) as { id: string }[]) await removeBriefFolder(supabase, projectId, b.id)

  revalidatePath(`/brands/${brandId}`)
  redirect(`/brands/${brandId}`)
}

export async function deleteBrand(brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: projects } = await supabase
    .from('projects')
    .select('id')
    .eq('brand_id', brandId)

  if (projects && projects.length > 0) {
    const ids = projects.map(p => p.id)
    // Same order as deleteProject: ids, rows, then folders.
    const { data: briefRows } = await supabase.from('project_briefs').select('id, project_id').in('project_id', ids)
    const { error: imgErr } = await supabase.from('project_images').delete().in('project_id', ids)
    if (imgErr) throw new Error(`Failed to delete project images: ${imgErr.message}`)
    const { error: projErr } = await supabase.from('projects').delete().eq('brand_id', brandId)
    if (projErr) throw new Error(`Failed to delete projects: ${projErr.message}`)
    for (const b of (briefRows ?? []) as { id: string; project_id: string }[]) {
      await removeBriefFolder(supabase, b.project_id, b.id)
    }
  }

  const { error: brandErr } = await supabase.from('brands').delete().eq('id', brandId)
  if (brandErr) throw new Error(`Failed to delete brand: ${brandErr.message}`)

  revalidatePath('/')
  redirect('/')
}

export async function addProfitEngineer(name: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { error } = await supabase.from('profit_engineers').insert({ name: name.trim() })
  if (error) throw new Error(`Failed to add profit engineer: ${error.message}`)
  // The dropdown that consumes this list only appears on brand pages.
  revalidatePath('/brands', 'layout')
}

export async function addInternalNote(
  projectId: string,
  brandId: string,
  content: string,
  displayName: string,
  attachmentUrls?: string[] | null,
  mentionedProfileIds?: string[] | null,
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const name = displayName.trim() || user.email?.split('@')[0] || 'Team'
  const cleanedAttachments = (attachmentUrls ?? []).filter(u => typeof u === 'string' && u.length > 0)

  const { data: inserted, error } = await supabase.from('project_comments').insert({
    project_id: projectId,
    author_name: name,
    author_id: user.id,
    content: content.trim(),
    track: 'note',
    asset_id: null,
    pin_x: null,
    pin_y: null,
    section_tag: null,
    attachment_urls: cleanedAttachments.length > 0 ? cleanedAttachments : null,
    audience: 'internal',
  }).select('id').single()
  if (error) throw new Error(`Failed to add note: ${error.message}`)

  // Notify @mentioned teammates (never the author themselves). Best-effort —
  // createNotifications swallows failures so a missing table never blocks the
  // note from posting.
  const mentions = (mentionedProfileIds ?? []).filter(id => id && id !== user.id)
  if (mentions.length > 0) {
    const snippet = content.trim().slice(0, 140)
    await createNotifications(mentions.map(recipient_id => ({
      recipient_id,
      actor_id: user.id,
      actor_label: name,
      type: 'mentioned' as const,
      project_id: projectId,
      brand_id: brandId,
      comment_id: (inserted as { id?: string } | null)?.id ?? null,
      title: `${name} mentioned you`,
      body: snippet || 'in a note',
      link: `/brands/${brandId}/projects/${projectId}`,
    })))
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function lockProjectOffer(projectId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { error } = await supabase.from('projects').update({
    offer_locked: true,
    offer_locked_at: new Date().toISOString(),
    offer_locked_by: user.email,
  }).eq('id', projectId)
  if (error) throw new Error(`Failed to lock offer: ${error.message}`)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function unlockProjectOffer(projectId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { error } = await supabase.from('projects').update({
    offer_locked: false,
    offer_locked_at: null,
    offer_locked_by: null,
  }).eq('id', projectId)
  if (error) throw new Error(`Failed to unlock offer: ${error.message}`)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function confirmOfferByClient(token: string) {
  // Anonymous client review action — service role (share_token authorizes).
  // The anon client is blocked by RLS, so the confirmation would silently not
  // persist and revert on refresh.
  const supabase = createServiceClient()

  const { data: project } = await supabase
    .from('projects')
    .select('id')
    .eq('share_token', token)
    .single()
  if (!project) throw new Error('Invalid review link.')

  const { error } = await supabase.from('projects').update({
    offer_locked: true,
    offer_locked_at: new Date().toISOString(),
    offer_locked_by: 'client',
  }).eq('id', project.id)
  if (error) throw new Error(`Failed to confirm offer: ${error.message}`)

  revalidatePath(`/review/${token}`)
}

export async function generateClientToken(brandId: string): Promise<string> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not authenticated.')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { randomBytes } = await import('crypto')
  const token = randomBytes(20).toString('hex')

  const { error } = await supabase.from('brands').update({ client_token: token }).eq('id', brandId)
  if (error) throw new Error(`Failed to save client token: ${error.message}`)
  revalidatePath(`/brands/${brandId}`)
  return token
}

export async function renameJourney(journeyId: string, brandId: string, newName: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { error } = await supabase
    .from('journeys')
    .update({ name: newName.trim() })
    .eq('id', journeyId)
  if (error) throw new Error(`Failed to rename journey: ${error.message}`)

  revalidatePath(`/brands/${brandId}`)
}

export async function deleteJourney(journeyId: string, brandId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { count } = await supabase
    .from('projects')
    .select('id', { count: 'exact', head: true })
    .eq('journey_id', journeyId)

  if ((count ?? 0) > 0) throw new Error('Cannot delete a journey that still has projects assigned to it.')

  const { error } = await supabase.from('journeys').delete().eq('id', journeyId)
  if (error) throw new Error(`Failed to delete journey: ${error.message}`)

  revalidatePath(`/brands/${brandId}`)
}

// Columns the project form is allowed to write. This is a RUNTIME whitelist, not
// just a TypeScript type: this is a server action, so the argument arrives from
// the browser and the compile-time type guarantees nothing about what actually
// shows up. Without it, a partial payload would let any column through —
// is_complete, share_token, the approval flags.
const EDITABLE_PROJECT_FIELDS = [
  'name', 'due_date',
  'stage_brief_due_date', 'stage_in_progress_due_date',
  'stage_internal_review_due_date', 'stage_client_review_due_date',
  'offer_description', 'offer', 'cta', 'headline', 'body_copy', 'supporting_message',
  'journey_id', 'marketing_moment', 'page_type',
  'product_featured', 'product_description', 'retail_price',
  'offer_dynamics_type', 'competitor_reference', 'client_ad_inspiration',
  'ad_copy_primary_text', 'ad_copy_description', 'ad_copy_url',
  'ad_headlines', 'ad_subcopies', 'ad_eyebrows',
  'product_images_link', 'lp_url', 'creatives_notes', 'shopify_coupon_code',
  'motion_link',
  // FKs to profiles.id. Replaces the old assigned_designer name string, which
  // this action no longer writes.
  'lp_editor_id', 'creative_editor_id',
] as const

export type EditableProjectValues = {
  name: string
  due_date: string | null
  stage_brief_due_date: string | null
  stage_in_progress_due_date: string | null
  stage_internal_review_due_date: string | null
  stage_client_review_due_date: string | null
  offer_description: string | null
  offer: string | null
  cta: string | null
  headline: string | null
  body_copy: string | null
  supporting_message: string | null
  journey_id: string | null
  marketing_moment: 1 | 2 | null
  page_type: string | null
  product_featured: string | null
  product_description: string | null
  retail_price: string | null
  offer_dynamics_type: string | null
  competitor_reference: string | null
  client_ad_inspiration: string | null
  ad_copy_primary_text: string | null
  ad_copy_description: string | null
  ad_copy_url: string | null
  ad_headlines: string[] | null
  ad_subcopies: string[] | null
  ad_eyebrows: string[] | null
  product_images_link: string | null
  lp_url: string | null
  creatives_notes: string | null
  shopify_coupon_code: string | null
  motion_link: string | null
  lp_editor_id: string | null
  creative_editor_id: string | null
}

// PARTIAL by design. It previously took all ~34 fields and wrote all ~34 on every
// save, which is only safe while every field is on screen at once. Under a tabbed
// layout the fields on the other tab are not rendered, so the form reads them as
// empty and the save writes empty over real data — an LP editor saving a URL
// would null product_featured, retail_price and product_images_link, and the
// creative bundle API would then serve an empty product to the next run.
//
// Only keys actually present are written. Anything absent is left alone, which
// also ends the copy-deck race: the form no longer claims ownership of fields it
// is not editing, so it cannot write back a stale copy bank it loaded on mount.
export async function updateProjectDetails(
  projectId: string,
  brandId: string,
  values: Partial<EditableProjectValues>
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const patch: Record<string, unknown> = {}
  for (const key of EDITABLE_PROJECT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(values, key) && values[key] !== undefined) {
      patch[key] = values[key]
    }
  }
  // Nothing to do beats writing {} and bumping the row for no reason.
  if (Object.keys(patch).length === 0) return

  // Re-mint the moment code when the name or the date changes — but ONLY while
  // both tracks are still in brief.
  //
  // A project created from an approved offer is named "September 2026 · M1
  // Moment" and gets MVS2MM150926, which is useless to search for. Someone
  // renames it a day later and the code should follow.
  //
  // The moment either track leaves brief, the code freezes for good: creative
  // is being built against it, a media buyer may already have typed it into an
  // ad name in Meta, and silently changing it would orphan that ad from every
  // report without erroring anywhere.
  if ('name' in patch || 'due_date' in patch) {
    const { data: cur } = await supabase
      .from('projects')
      .select('name, due_date, lp_stage, creatives_stage, moment_code, brands(name)')
      .eq('id', projectId)
      .single()
    const row = cur as {
      name: string; due_date: string | null
      lp_stage: string; creatives_stage: string
      moment_code: string | null
      brands: { name: string } | { name: string }[] | null
    } | null
    const stillBrief = row?.lp_stage === 'brief' && row?.creatives_stage === 'brief'
    if (row && stillBrief) {
      const brand = Array.isArray(row.brands) ? row.brands[0] : row.brands
      const next = momentCode(
        brand?.name ?? '',
        (patch.name as string | undefined) ?? row.name,
        (patch.due_date as string | undefined) ?? row.due_date,
      )
      // Only write a change, and never write a null over a code we already have.
      if (next && next !== row.moment_code) patch.moment_code = next
    }
  }

  // An editor changed from the edit form is an assignment like any other: read
  // the current pair so the change can be logged once the save lands.
  const editorKeys = (['lp_editor_id', 'creative_editor_id'] as const).filter(k => k in patch)
  const prevEditors = editorKeys.length > 0 && eventsEnabled()
    ? (await supabase.from('projects').select('lp_editor_id, creative_editor_id').eq('id', projectId).single()).data as
        { lp_editor_id: string | null; creative_editor_id: string | null } | null
    : null

  const { error } = await supabase
    .from('projects')
    .update(patch)
    .eq('id', projectId)
  if (error) {
    // 23505 = the unique index. Two briefs on the same brand, same day, same
    // initials — vanishingly rare, but it must not block the rename.
    if ((error as { code?: string }).code === '23505' && 'moment_code' in patch) {
      delete patch.moment_code
      const { error: retry } = await supabase.from('projects').update(patch).eq('id', projectId)
      if (retry) throw new Error(`Failed to update project: ${retry.message}`)
    } else {
      throw new Error(`Failed to update project: ${error.message}`)
    }
  }

  if (prevEditors) {
    const actor = actorFromUser(user)
    await logEvents(editorKeys
      .filter(k => ((patch[k] as string | null) || null) !== prevEditors[k])
      .map(k => ({
        event_type: 'assigned' as const,
        card_id: projectId,
        brand_id: brandId,
        track: k === 'lp_editor_id' ? 'lp' as const : 'creative' as const,
        ...actor,
        payload: { assignee_id: (patch[k] as string | null) || null, previous_assignee_id: prevEditors[k], via: 'edit_form' },
      })))
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/')
}

// Assign (or clear, with profileId = null) a project's editor for one track.
// Track-parameterized in the same shape as updateProjectStage, since LP and
// Creative are parallel tracks everywhere else in the app.
//
// Replaces assignProjectDesigner, which wrote the bare name string
// `assigned_designer` and — unlike every sibling action — checked only that
// someone was logged in, not that they were an editor. That gate is added here.
export async function assignProjectEditor(
  projectId: string,
  brandId: string,
  track: EditorTrack,
  profileId: string | null,
): Promise<void> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { column, capability } = EDITOR_TRACK_META[track]

  // Guard the FK before writing: a profile id that doesn't exist, or one whose
  // capability flag is off, would otherwise be accepted by the column and only
  // surface later as an editor who can't be picked again.
  if (profileId) {
    const { data: profile } = await supabase
      .from('profiles')
      .select(`id, ${capability}`)
      .eq('id', profileId)
      .single()
    if (!profile) throw new Error('Unknown editor.')
    if (!(profile as unknown as Record<string, boolean>)[capability]) {
      throw new Error(`That person isn't a ${EDITOR_TRACK_META[track].label}.`)
    }
  }

  const prev = eventsEnabled()
    ? (await supabase.from('projects').select(column).eq('id', projectId).single()).data
    : null

  const { error } = await supabase
    .from('projects')
    .update({ [column]: profileId })
    .eq('id', projectId)
  if (error) throw new Error(`Failed to assign editor: ${error.message}`)

  const prevAssignee = prev ? (prev as unknown as Record<string, string | null>)[column] : null
  if (prev && prevAssignee !== profileId) {
    await logEvents([{
      event_type: 'assigned',
      card_id: projectId,
      brand_id: brandId,
      track: track === 'creative' ? 'creative' : 'lp',
      ...actorFromUser(user),
      payload: { assignee_id: profileId, previous_assignee_id: prevAssignee },
    }])
  }

  // Notify the newly-assigned editor (never self-assign, and never on a no-op
  // re-assign to the same person). Best-effort — createNotifications swallows
  // its own failures so a missing table never blocks the assignment.
  if (profileId && profileId !== user.id && prevAssignee !== profileId) {
    const { data: proj } = await supabase.from('projects').select('name').eq('id', projectId).single()
    const label = EDITOR_TRACK_META[track].label
    await createNotifications([{
      recipient_id: profileId,
      actor_id: user.id,
      actor_label: user.email ?? user.id,
      type: 'assigned',
      project_id: projectId,
      brand_id: brandId,
      title: `You're now the ${label}`,
      body: (proj as { name?: string } | null)?.name ?? 'A project',
      link: `/brands/${brandId}/projects/${projectId}`,
    }])
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath('/pipeline')
  revalidatePath('/')
}

export async function saveProjectCopy(
  projectId: string,
  brandId: string,
  copy: { ad_headlines: string[]; ad_eyebrows: string[]; ad_subcopies: string[] }
): Promise<void> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { error } = await supabase
    .from('projects')
    .update(copy)
    .eq('id', projectId)
  if (error) throw new Error(`Failed to save copy: ${error.message}`)

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

export async function generateProjectCopy(
  projectId: string,
): Promise<{ ok: true; headlines: string[]; eyebrows: string[]; subheads: string[] } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  try {
    const { data: project } = await supabase
      .from('projects')
      .select('offer, offer_description, brand_id')
      .eq('id', projectId)
      .single()

    if (!project) return { ok: false, error: 'Project not found.' }

    const [{ data: brand }, { data: dna }] = await Promise.all([
      supabase.from('brands').select('name').eq('id', project.brand_id).single(),
      supabase.from('brand_dna').select('prompt_modifier').eq('brand_id', project.brand_id).eq('is_active', true).maybeSingle(),
    ])

    // Hypercare brands never generate. Checked here (not just in the UI) so the
    // model is never called and no copy can reach the client to be rendered,
    // regardless of how the action is invoked.
    const { hypercareFor, hypercareCopyMessage } = await import('@/lib/hypercare')
    const rule = hypercareFor(brand?.name)
    if (rule) return { ok: false, error: hypercareCopyMessage(rule) }

    const offerText = [project.offer, project.offer_description].filter(Boolean).join('\n')
    if (!offerText.trim()) return { ok: false, error: 'Please fill in the offer fields before generating copy.' }

    const { generateAdCopy } = await import('@/lib/ai/gemini')
    const deck = await generateAdCopy(
      offerText,
      brand?.name ?? 'Brand',
      dna?.prompt_modifier ?? '',
    )

    return { ok: true, headlines: deck.headlines, eyebrows: deck.eyebrows, subheads: deck.subheads }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unknown error.' }
  }
}

export async function signOut() {
  const supabase = await createClient()
  await supabase.auth.signOut()
  redirect('/login')
}

// Manual corrections to the active Brand DNA record — edits apply in place
// (no version bump; ✦ Rebuild still creates new versions). Only fields present
// in the form are touched, so partial edit UIs stay safe.
export async function updateBrandDna(
  formData: FormData,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const brandId = formData.get('brand_id') as string
  if (!brandId) return { ok: false, error: 'Missing brand id.' }

  const { TEXT_FIELDS } = await import('@/lib/ai/brand-dna-schema')
  // research_markdown is the raw dossier — regenerated, never hand-edited.
  const stringFields = TEXT_FIELDS.filter(f => f !== 'research_markdown')
  const arrayFields = [
    'voice_adjectives', 'background_colors', 'top_pain_points',
    'proof_points', 'common_offers', 'top_objections', 'winning_hooks',
  ] as const

  const updates: Record<string, unknown> = {}
  for (const f of stringFields) {
    if (formData.has(f)) updates[f] = (formData.get(f) as string).trim() || null
  }
  for (const f of arrayFields) {
    if (!formData.has(f)) continue
    // Array columns are NOT NULL in brand_dna — an emptied list saves as [],
    // matching what a DNA build inserts (null here violates the constraint).
    updates[f] = (formData.get(f) as string).split('\n').map(s => s.trim()).filter(Boolean)
  }
  if (formData.has('client_context')) updates.client_context = (formData.get('client_context') as string).trim() || null
  if (Object.keys(updates).length === 0) return { ok: true }
  updates.updated_at = new Date().toISOString()

  const { error } = await supabase
    .from('brand_dna')
    .update(updates)
    .eq('brand_id', brandId)
    .eq('is_active', true)

  if (error) return { ok: false, error: `Failed to save Brand DNA edits: ${error.message}` }

  revalidatePath(`/brands/${brandId}`)
  return { ok: true }
}

// ── Brand logo ───────────────────────────────────────────────────────────
//
// One logo per brand, on the ACTIVE brand_dna row, so every project of the brand
// shows the same file and a DNA rebuild carries it forward (buildBrandDnaFromAll copies
// prevActive.logo_url). The bytes go browser -> Storage on a signed URL: through
// a Server Action they hit the 1MB body limit, and a print-quality PNG logo is
// often bigger than that.
//
// project-images is PUBLIC. That is right for a logo (it goes on ads) and the
// path carries nothing sensitive.

const LOGO_TYPES: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg',
}
const MAX_LOGO_BYTES = 10 * 1024 * 1024

export async function createBrandLogoUploadUrl(
  brandId: string,
  contentType: string,
  byteSize: number,
): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) return { ok: false, error: 'Not authorized.' }

  if (!isUuid(brandId)) return { ok: false, error: 'Unknown brand.' }
  const ext = LOGO_TYPES[contentType]
  if (!ext) return { ok: false, error: 'A logo can be PNG, JPG, WebP or SVG.' }
  if (!Number.isFinite(byteSize) || byteSize <= 0) return { ok: false, error: 'That file is empty.' }
  if (byteSize > MAX_LOGO_BYTES) {
    return { ok: false, error: `That file is ${(byteSize / 1048576).toFixed(1)}MB — a logo can be up to ${MAX_LOGO_BYTES / 1048576}MB.` }
  }

  const path = `brand-logos/${brandId}-${Date.now()}.${ext}`
  const { data, error } = await supabase.storage.from('project-images').createSignedUploadUrl(path)
  if (error || !data) return { ok: false, error: `Could not start the upload: ${error?.message ?? 'no URL'}` }
  return { ok: true, path: data.path, token: data.token }
}

export async function saveBrandLogo(
  brandId: string,
  path: string,
): Promise<{ ok: true; logoUrl: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) return { ok: false, error: 'Not authorized.' }

  if (!isUuid(brandId)) return { ok: false, error: 'Unknown brand.' }
  // Only a path this brand's upload URL could have produced.
  const name = path.startsWith('brand-logos/') ? path.slice('brand-logos/'.length) : ''
  if (!new RegExp(`^${brandId}-\\d+\\.(png|jpg|webp|svg)$`).test(name)) return { ok: false, error: 'Unexpected logo path.' }
  const { data: found, error: listErr } = await supabase.storage.from('project-images').list('brand-logos', { search: name, limit: 5 })
  if (listErr) return { ok: false, error: `Could not check the upload: ${listErr.message}` }
  if (!found?.some(o => o.name === name)) return { ok: false, error: 'The logo did not finish uploading. Try again.' }

  const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(path)

  const { data: active } = await supabase
    .from('brand_dna')
    .select('id')
    .eq('brand_id', brandId)
    .eq('is_active', true)
    .maybeSingle()

  if (active) {
    const { error } = await supabase.from('brand_dna').update({ logo_url: publicUrl }).eq('id', active.id)
    if (error) return { ok: false, error: `Failed to save the logo: ${error.message}` }
  } else {
    // No DNA row yet — create a stub active row that just holds the logo, so
    // it has somewhere to live. A later Build pass supersedes it (version 2)
    // and carries the logo forward.
    const { error } = await supabase.from('brand_dna').insert({
      brand_id: brandId,
      version: 1,
      is_active: true,
      logo_url: publicUrl,
    })
    if (error) return { ok: false, error: `Failed to save the logo: ${error.message}` }
  }

  // 'layout' reaches the brand page and every project page under it.
  revalidatePath(`/brands/${brandId}`, 'layout')
  return { ok: true, logoUrl: publicUrl }
}


// ── The Creatives tab's repeating lists ─────────────────────────────────────
//
// Kept OUT of updateProjectDetails on purpose. That action copies values
// verbatim into its patch and has nowhere to put validation, and these two
// columns need real shape work on the way in: the payload arrives from the
// browser, so a stored "javascript:..." would otherwise be handed straight to an
// href. Keeping them out of EDITABLE_PROJECT_FIELDS also means the live page's
// edit form structurally cannot touch them — one writer per column.
const MAX_LIST_ROWS = 40

export async function updateProjectLists(
  projectId: string,
  brandId: string,
  values: {
    products?: { id?: string; name: string; url?: string | null; assets_url?: string | null; group?: string | null; image_url?: string | null }[]
    competitors?: { id?: string; name: string; site_url?: string | null; motion_url?: string | null }[]
    top_performers?: { id?: string; name: string; motion_url?: string | null; link?: string | null }[]
    asset_folders?: { id?: string; label: string; url?: string | null }[]
  },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const link = (v: unknown) => (typeof v === 'string' && /^https?:\/\//i.test(v.trim()) ? v.trim() : null)
  const newId = () => globalThis.crypto?.randomUUID?.() ?? `p-${Math.random().toString(36).slice(2)}`

  const patch: Record<string, unknown> = {}

  if (Array.isArray(values.products)) {
    const rows = values.products.slice(0, MAX_LIST_ROWS)
      .map(r => ({ id: text(r.id) || newId(), name: text(r.name), url: link(r.url), assets_url: link(r.assets_url), group: text(r.group) || null, image_url: link(r.image_url) }))
      .filter(r => r.name.length > 0)  // an unnamed row is worse than no row
    patch.products = rows
    // The mirror. Several surfaces still read product_featured, including the
    // no-login client review page and the token-authed creative bundle API, so
    // it has to stay true or those go blank.
    const { productNamesLine } = await import('@/lib/products')
    patch.product_featured = productNamesLine(rows)
  }

  if (Array.isArray(values.competitors)) {
    patch.competitors = values.competitors.slice(0, MAX_LIST_ROWS)
      .map(r => ({ id: text(r.id) || newId(), name: text(r.name), site_url: link(r.site_url), motion_url: link(r.motion_url) }))
      .filter(r => r.name.length > 0)
    // competitor_reference is NOT mirrored — it is prose, and overwriting it
    // with a name list destroys the reasoning it exists to hold. motion_link is
    // never touched here either: it is our own Motion board, not a competitor's.
  }

  if (Array.isArray(values.top_performers)) {
    // Ours, not a competitor's — a separate column so our own client can never
    // end up rendered under a heading that says "Competitors".
    patch.top_performers = values.top_performers.slice(0, MAX_LIST_ROWS)
      .map(r => ({ id: text(r.id) || newId(), name: text(r.name), motion_url: link(r.motion_url), link: link(r.link) }))
      .filter(r => r.name.length > 0)
  }

  if (Array.isArray(values.asset_folders)) {
    // Folders covering the whole job, as opposed to a link on one product.
    patch.asset_folders = values.asset_folders.slice(0, MAX_LIST_ROWS)
      .map(r => ({ id: text(r.id) || newId(), label: text(r.label), url: link(r.url) }))
      .filter(r => r.label.length > 0)
  }

  if (Object.keys(patch).length === 0) return

  const { error } = await supabase.from('projects').update(patch).eq('id', projectId)
  if (error) throw new Error(`Failed to save: ${error.message}`)

  revalidatePath(`/preview/project/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

// Bullet summary of the offer, cached on the row. A reading aid, never ad copy —
// see src/lib/ai/offer-summary.ts. Cached because the model costs money and two
// editors opening the same project should read the same summary; the source text
// is stored alongside so an edited offer marks the bullets stale instead of
// silently describing the previous offer.
export async function summariseProjectOffer(
  projectId: string,
  brandId: string,
): Promise<{ ok: true; bullets: string[] } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: project } = await supabase
    .from('projects')
    .select('offer, offer_description')
    .eq('id', projectId)
    .single()
  if (!project) return { ok: false, error: 'Project not found.' }

  const source = [project.offer, project.offer_description].filter(Boolean).join('\n').trim()
  if (!source) return { ok: false, error: 'There is no offer to summarise yet.' }

  try {
    const { summariseOffer } = await import('@/lib/ai/offer-summary')
    const bullets = await summariseOffer(source)
    const { error } = await supabase
      .from('projects')
      .update({ offer_summary: bullets, offer_summary_source: source })
      .eq('id', projectId)
    if (error) return { ok: false, error: `Summary generated but could not be saved: ${error.message}` }

    revalidatePath(`/preview/project/${projectId}`)
    revalidatePath(`/brands/${brandId}/projects/${projectId}`)
    return { ok: true, bullets }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not summarise the offer.' }
  }
}


// Propose the product list from the brief. Deliberately DOES NOT SAVE: the
// caller opens the editor pre-filled with this and a person presses Save. There
// are already 179 products on file, some curated by hand, and a model must not
// be able to replace them because someone clicked a button once.
export async function proposeProjectProducts(
  projectId: string,
): Promise<{ ok: true; products: { name: string; group: string | null; url: string | null }[] } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: project } = await supabase
    .from('projects')
    .select('offer, offer_description, product_featured, product_description')
    .eq('id', projectId)
    .single()
  if (!project) return { ok: false, error: 'Project not found.' }

  // Everything that describes what is being sold. product_featured goes in as
  // well as the prose: it is often the only place the exact SKU names appear.
  const brief = [
    project.product_featured && `PRODUCTS: ${project.product_featured}`,
    project.product_description && `PRODUCT NOTES: ${project.product_description}`,
    project.offer && `OFFER: ${project.offer}`,
    project.offer_description && `OFFER DETAIL: ${project.offer_description}`,
  ].filter(Boolean).join('\n\n').trim()

  if (!brief) return { ok: false, error: 'There is no brief to read yet — fill in the offer or the products first.' }

  try {
    const { extractProductsFromBrief } = await import('@/lib/ai/brief-products')
    const products = await extractProductsFromBrief(brief)
    if (!products.length) return { ok: false, error: 'Could not find any products in the brief.' }
    return { ok: true, products }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not read the brief.' }
  }
}


// Pull a thumbnail for every product that has a link, and cache it on the row.
//
// Fetched on demand and stored, never fetched on render: a project page must not
// depend on someone else's storefront being up, and 179 products would otherwise
// mean 179 outbound requests per page view.
//
// Products WITHOUT a link are left alone — there is nothing to look at. Products
// whose link is a collection or campaign page are also left alone rather than
// given the store logo, which is what og:image returns for those.
export async function fetchProductThumbnails(
  projectId: string,
  brandId: string,
): Promise<{ ok: true; found: number; checked: number; skipped: number } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: project } = await supabase
    .from('projects')
    .select('products')
    .eq('id', projectId)
    .single()
  if (!project) return { ok: false, error: 'Project not found.' }

  const { readProducts } = await import('@/lib/products')
  const products = readProducts(project as { products?: unknown })
  const withLinks = products.filter(p => p.url && !p.image_url)
  if (!withLinks.length) {
    return { ok: false, error: products.some(p => p.url)
      ? 'Every linked product already has an image. Remove one in the editor to re-fetch it.'
      : 'No product links to read yet — add a link to a product first.' }
  }

  const { fetchProductThumbnail } = await import('@/lib/product-thumbs')

  // Sequential on purpose. This hits a client's live storefront; a burst of 20
  // parallel requests from one IP is how you get rate-limited by their CDN.
  //
  // Only products with NO image are fetched. A pasted screenshot is a deliberate
  // choice — someone looked at the store, decided the product page photo was
  // wrong or missing, and took their own. Overwriting that with the store's
  // image undoes the fix every time this button is pressed.
  const fetched = new Map<string, string>()
  let found = 0, skipped = 0
  for (const prod of products) {
    if (!prod.url || prod.image_url) continue
    const r = await fetchProductThumbnail(prod.url)
    if (r.image) { fetched.set(prod.id, r.image); found++ }
    else if (r.reason === 'not-a-product-page') skipped++
  }

  // RE-READ before writing. The loop above can run for minutes; the list read at
  // the start is stale by now, and writing it back would silently undo anything
  // saved in the meantime. Merge onto what is there NOW, by product id.
  const { data: fresh } = await supabase
    .from('projects').select('products').eq('id', projectId).single()
  const current = readProducts(fresh as { products?: unknown })
  const next = current.map(prod =>
    !prod.image_url && fetched.has(prod.id) ? { ...prod, image_url: fetched.get(prod.id)! } : prod,
  )

  const { error } = await supabase.from('projects').update({ products: next }).eq('id', projectId)
  if (error) return { ok: false, error: `Found ${found} but could not save: ${error.message}` }

  revalidatePath(`/preview/project/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return { ok: true, found, checked: withLinks.length, skipped }
}


// A pasted screenshot as a product reference.
//
// Getting the right product into the CRM is the hard part: a link only helps
// when the store has a clean PDP, and plenty of these are collection pages,
// bundles or SKUs that never got their own page. Pasting a screenshot is the
// one route that always works.
//
// Stored in the same bucket as everything else, under products/, and returned as
// a URL the caller writes onto the product row — this action does not touch the
// project, so a failed upload can never half-write a product list.
export async function uploadProductImage(
  formData: FormData,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const file = formData.get('file') as File | null
  const projectId = (formData.get('project_id') as string | null) ?? ''
  if (!file) return { ok: false, error: 'No image found.' }
  if (!file.type.startsWith('image/')) return { ok: false, error: 'That is not an image.' }
  // A pasted screenshot is a few hundred KB. Anything past 10MB is a mistake.
  if (file.size > 10 * 1024 * 1024) return { ok: false, error: 'That image is over 10MB.' }

  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
    const path = `products/${projectId || 'unfiled'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

    const { error: upErr } = await supabase.storage
      .from('project-images')
      .upload(path, buffer, { contentType: file.type, upsert: false, cacheControl: '31536000' })
    if (upErr) return { ok: false, error: `Upload failed: ${upErr.message}` }

    const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(path)
    return { ok: true, url: publicUrl }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Upload failed.' }
  }
}


// Save the copy deck's sign-off.
//
// Whole-state write: the caller sends every verdict it is showing, and that
// becomes the new set. Anything absent is treated as unreviewed, which is what
// unticking a box means.
//
// Lines are keyed by TEXT, not index — see the migration. A line that gets
// edited therefore loses its approval, which is the correct outcome rather than
// a bug: changed copy has not been signed off.
export async function saveCopyApprovals(
  projectId: string,
  brandId: string,
  verdicts: { text: string; status: 'approved' | 'rejected' }[],
): Promise<{ ok: true; by: string; at: string } | { ok: false; error: string }> {
  // Sign-off does NOT delete copy. Lines that are not approved are hidden by the
  // deck, not removed from the project — a verdict is a view, and deleting on
  // save meant a routine click could bin lines nobody had reviewed yet.
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Who signed it off, in the form a person reads. Falls back to the email so
  // there is never an anonymous approval.
  const { getCachedProfiles } = await import('@/lib/profiles')
  const profiles = await getCachedProfiles()
  const me = profiles.find(x => x.email.toLowerCase() === (user.email ?? '').toLowerCase())
  const by = me?.full_name || user.email || 'Unknown'
  const at = new Date().toISOString()

  const clean = verdicts
    .map(v => ({ text: (v.text ?? '').trim(), status: v.status, at, by }))
    .filter(v => v.text.length > 0 && (v.status === 'approved' || v.status === 'rejected'))
    .slice(0, 200)

  const { data: existing } = await supabase
    .from('projects')
    .select('copy_approvals')
    .eq('id', projectId)
    .single()

  const { readCopyApprovals } = await import('@/lib/products')
  const prev = readCopyApprovals((existing ?? {}) as { copy_approvals?: unknown })

  // Preserve who FIRST gave a verdict that has not changed — re-saving the panel
  // should not rewrite every line's attribution to whoever pressed the button.
  const lines = clean.map(v => {
    const before = prev.lines.find(l => l.text.trim() === v.text && l.status === v.status)
    return before ?? v
  })

  const entry = {
    at, by,
    approved: lines.filter(l => l.status === 'approved').length,
    rejected: lines.filter(l => l.status === 'rejected').length,
  }
  // Newest first, capped. The log answers "who signed this off" months later;
  // an unbounded audit trail on a JSONB column is a slow page, not a feature.
  const log = [entry, ...prev.log].slice(0, 25)

  const { error } = await supabase
    .from('projects')
    .update({ copy_approvals: { lines, log, removed: prev.removed } })
    .eq('id', projectId)
  if (error) return { ok: false, error: `Could not save: ${error.message}` }

  revalidatePath(`/preview/project/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return { ok: true, by, at }
}

// Recovery only. Nothing prunes any more, but a deck pruned before that changed
// still has its lines archived, and they should not be stranded there.
// Put back everything a prune removed. The archive exists so a mis-click is a
// click to undo rather than an afternoon of rewriting copy.
export async function restorePrunedCopy(
  projectId: string,
  brandId: string,
): Promise<{ ok: true; restored: number } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: project } = await supabase
    .from('projects')
    .select('copy_approvals, ad_headlines, ad_subcopies, ad_eyebrows')
    .eq('id', projectId)
    .single()
  if (!project) return { ok: false, error: 'Project not found.' }

  const { readCopyApprovals } = await import('@/lib/products')
  const state = readCopyApprovals(project as { copy_approvals?: unknown })
  if (!state.removed.length) return { ok: false, error: 'Nothing to restore.' }

  const patch: Record<string, unknown> = {}
  let restored = 0
  for (const col of ['ad_headlines', 'ad_subcopies', 'ad_eyebrows'] as const) {
    const current: string[] = Array.isArray(project[col]) ? project[col] as string[] : []
    const back = state.removed
      .filter(r => r.column === col)
      .map(r => r.text)
      .filter(t => !current.some(c => (c ?? '').trim() === t.trim()))
    if (back.length) { patch[col] = [...current, ...back]; restored += back.length }
  }
  patch.copy_approvals = { lines: state.lines, log: state.log, removed: [] }

  const { error } = await supabase.from('projects').update(patch).eq('id', projectId)
  if (error) return { ok: false, error: `Could not restore: ${error.message}` }

  revalidatePath(`/preview/project/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return { ok: true, restored }
}


// The brand bible: what an editor needs to know about a client before they start.
//
// Asked for on the editors' call, 1 Sep — AI tolerance, standing complaints, the
// things you only learn by working on a brand for six weeks. Stored on the BRAND
// and shown on every one of its projects, so swapping who works on a brand does
// not mean relearning it.
export async function updateBrandBrief(
  brandId: string,
  values: { brand_notes?: string | null; ai_sensitivity?: number | null; brand_guidelines?: string | null },
  revalidateProjectId?: string,
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const patch: Record<string, unknown> = {}
  if ('brand_notes' in values) {
    const t = typeof values.brand_notes === 'string' ? values.brand_notes.trim() : ''
    patch.brand_notes = t || null
  }
  if ('brand_guidelines' in values) {
    const t = typeof values.brand_guidelines === 'string' ? values.brand_guidelines.trim() : ''
    patch.brand_guidelines = t || null
  }
  if ('ai_sensitivity' in values) {
    const n = values.ai_sensitivity
    // Out of range becomes null rather than clamping: a value we cannot explain
    // is worse than no value, and the constraint would reject it anyway.
    patch.ai_sensitivity = typeof n === 'number' && n >= 0 && n <= 3 ? Math.round(n) : null
  }
  if (Object.keys(patch).length === 0) return

  const { error } = await supabase.from('brands').update(patch).eq('id', brandId)
  if (error) throw new Error(`Failed to save: ${error.message}`)

  revalidatePath(`/brands/${brandId}`)
  if (revalidateProjectId) {
    revalidatePath(`/preview/project/${revalidateProjectId}`)
    revalidatePath(`/brands/${brandId}/projects/${revalidateProjectId}`)
  }
}

// ── Brand documents ─────────────────────────────────────────────────────────
//
// The pasted guidelines box answers "what is the rule". These answer "send me
// the actual brand book". Same two-step shape as createRevisionUploadUrl /
// attachRevisionUpload, and for the same reason: a Server Action body is capped
// at 1MB by Next and 4.5MB by Vercel, and a brand book is 5-40MB. The browser
// uploads straight to Storage with a short-lived signed URL, and these actions
// only ever see a path and a few hundred bytes of metadata.
//
// Different bucket from everything else. brand-docs is PRIVATE: project-images
// grants SELECT to role `public` over the whole bucket, so an object in it is
// world-readable AND world-listable by anyone holding the anon key. A client's
// brand book is not ours to publish. Every read below is signed, short-lived,
// and minted only after canEdit().

// 15 minutes. Not shorter: a browser PDF viewer fetches a large file in RANGE
// requests as the reader scrolls, against the same URL — a 60-second token
// makes page 30 of a 40MB book fail to load.
const BRAND_DOC_URL_TTL_SECONDS = 900

export async function createBrandDocumentUploadUrl(
  brandId: string,
  contentType: string,
  byteSize: number,
): Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(brandId)) return { ok: false, error: 'Unknown brand.' }

  const spec = BRAND_DOC_TYPES[contentType]
  if (!spec) {
    return { ok: false, error: 'Only documents (PDF, Word, PowerPoint, Excel, .txt), images, fonts and .zip files can be attached.' }
  }
  if (!Number.isFinite(byteSize) || byteSize <= 0) return { ok: false, error: 'That file is empty.' }
  if (byteSize > MAX_BRAND_DOC_BYTES) {
    return { ok: false, error: `That file is ${(byteSize / 1048576).toFixed(1)}MB — the limit is ${MAX_BRAND_DOC_BYTES / 1048576}MB.` }
  }

  const path = brandDocPath(brandId, contentType)

  const { data, error } = await supabase.storage.from(BRAND_DOC_BUCKET).createSignedUploadUrl(path)
  if (error || !data) {
    // Bucket missing is the one failure worth naming, because it means the
    // migration has not been run and nothing else will work either.
    const msg = /not found|bucket/i.test(error?.message ?? '')
      ? 'The brand-docs bucket does not exist yet — run 20260906_add_brand_documents.sql.'
      : error?.message ?? 'Could not start the upload.'
    return { ok: false, error: msg }
  }
  return { ok: true, path: data.path, token: data.token }
}

// Second half: the bytes are already in Storage, so this only records them.
// Primitives only, deliberately — the moment someone "simplifies" this to take
// a File or FormData, the 1MB Server Action cap is back and every upload over a
// megabyte starts failing again.
export async function attachBrandDocument(
  brandId: string,
  input: { path: string; fileName: string; contentType: string; byteSize: number; kind?: DocKind; autofill?: boolean },
  revalidateProjectId?: string,
): Promise<{ ok: true; documentId: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  const kind = input.kind ?? (revalidateProjectId ? 'guidelines' : undefined)
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(brandId)) return { ok: false, error: 'Unknown brand.' }

  // The path is minted by createBrandDocumentUploadUrl above; check it anyway,
  // since this argument arrives from the browser.
  if (!input.path.startsWith(`${brandId}/`) || input.path.includes('..')) {
    return { ok: false, error: 'That upload does not belong to this brand.' }
  }
  const spec = BRAND_DOC_TYPES[input.contentType]
  if (!spec) return { ok: false, error: 'That file type is not accepted.' }
  if (!input.path.endsWith(`.${spec.ext}`)) return { ok: false, error: 'That upload does not match its type.' }
  if (!Number.isFinite(input.byteSize) || input.byteSize <= 0 || input.byteSize > MAX_BRAND_DOC_BYTES) {
    return { ok: false, error: 'That file is outside the size limit.' }
  }

  // Attribution by email, not by id: profiles.id is not reliably the auth uid
  // here — the project loader matches on email for exactly this reason.
  const { data: prof } = await supabase
    .from('profiles').select('full_name').ilike('email', user.email ?? '').maybeSingle()
  const uploadedByName =
    (prof as { full_name: string | null } | null)?.full_name || user.email || 'Unknown'

  const { data, error } = await supabase
    .from('brand_documents')
    .insert({
      brand_id: brandId,
      storage_path: input.path,
      file_name: safeDocName(input.fileName, input.contentType),
      mime_type: input.contentType,
      byte_size: Math.round(input.byteSize),
      uploaded_by: user.id,
      uploaded_by_name: uploadedByName,
      // Project pages only have the guidelines panel, so their uploads are guidelines.
      ...(kind && kind in DOC_KINDS ? { kind } : {}),
    })
    .select('id')
    .single()

  if (error) {
    // 42P01 = relation does not exist. Say so, rather than leaking PostgREST
    // prose to an editor who cannot act on it.
    if (error.code === '42P01') {
      return { ok: false, error: 'Brand documents are not set up yet — run 20260906_add_brand_documents.sql.' }
    }
    return { ok: false, error: `Could not save that document: ${error.message}` }
  }

  revalidatePath(`/brands/${brandId}`)
  if (revalidateProjectId) {
    revalidatePath(`/preview/project/${revalidateProjectId}`)
    revalidatePath(`/brands/${brandId}/projects/${revalidateProjectId}`)
  }
  // A contract file gets its record from the database (see
  // 20261111b_contract_file_makes_contract.sql); read the terms in once this
  // response is sent. The contract form reads them itself, so it opts out.
  if (kind === 'contract' && input.autofill !== false) {
    const documentId = (data as { id: string }).id
    after(async () => {
      try { await autofillContract(brandId, documentId); revalidatePath(`/brands/${brandId}`) }
      catch (e) { console.error('[contract autofill]', e) }
    })
  }
  return { ok: true, documentId: (data as { id: string }).id }
}

// Removing a document DOES delete the storage object. It is a client's
// confidential file in a private bucket with no listing UI: an orphan would be
// invisible to everyone, deletable by nobody, and still sitting there — which
// makes "Remove" a lie on the one class of file where that matters most.
//
// Row first, object second, and a failed object delete does not fail the
// action. A row pointing at bytes that are gone is a broken View button for
// everyone; bytes with no row are an orphan only we can see. The second is the
// better failure, so it is the one we take.
export async function removeBrandDocument(
  documentId: string,
  brandId: string,
  revalidateProjectId?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // No per-row ownership check, unlike deleteBrandComment. A comment is
  // somebody's opinion and removing it erases their warning; a document is the
  // brand's own property that anyone on the account may have to correct. The
  // browser confirms before calling this.
  const { data: row } = await supabase
    .from('brand_documents')
    .select('storage_path')
    .eq('id', documentId)
    .eq('brand_id', brandId)
    .maybeSingle()
  if (!row) return { ok: false, error: 'That document is already gone.' }

  const { error } = await supabase
    .from('brand_documents').delete().eq('id', documentId).eq('brand_id', brandId)
  if (error) return { ok: false, error: `Could not remove it: ${error.message}` }

  const path = (row as { storage_path: string }).storage_path
  const { error: rmErr } = await supabase.storage.from(BRAND_DOC_BUCKET).remove([path])
  if (rmErr) console.error('[removeBrandDocument] orphaned object', path, rmErr.message)

  revalidatePath(`/brands/${brandId}`)
  if (revalidateProjectId) {
    revalidatePath(`/preview/project/${revalidateProjectId}`)
    revalidatePath(`/brands/${brandId}/projects/${revalidateProjectId}`)
  }
  return { ok: true }
}

// Signed on click, never stored and never embedded in the rendered HTML. A URL
// baked into the page at render would be stale by the time a tab left open for
// twenty minutes is clicked, and would sit in the HTML for anything that
// scrapes or caches it.
export async function getBrandDocumentUrl(
  documentId: string,
  mode: 'view' | 'download',
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: row } = await supabase
    .from('brand_documents')
    .select('storage_path, file_name')
    .eq('id', documentId)
    .maybeSingle()
  if (!row) return { ok: false, error: 'That document is no longer here.' }

  const doc = row as { storage_path: string; file_name: string }

  const { data, error } = await supabase.storage
    .from(BRAND_DOC_BUCKET)
    .createSignedUrl(
      doc.storage_path,
      BRAND_DOC_URL_TTL_SECONDS,
      // download: <name> is what makes STORAGE send
      // Content-Disposition: attachment. A cross-origin <a download> cannot —
      // see the note in BrandDocuments.tsx.
      mode === 'download' ? { download: asciiDocName(doc.file_name) } : undefined,
    )
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not open that document.' }
  return { ok: true, url: data.signedUrl }
}

/** Signed view URLs for several of one brand's documents in one round trip.
 *  Feeds the Brand kit's "Download all", which zips them in the browser. */
export async function getBrandDocumentUrls(
  brandId: string,
  documentIds: string[],
): Promise<{ ok: true; files: { name: string; url: string }[] } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) return { ok: false, error: 'Not authorized.' }
  const ids = documentIds.filter(isUuid).slice(0, 200)
  if (!ids.length) return { ok: true, files: [] }
  const { data: rows } = await supabase
    .from('brand_documents').select('storage_path, file_name').eq('brand_id', brandId).in('id', ids)
  const docs = (rows ?? []) as { storage_path: string; file_name: string }[]
  if (!docs.length) return { ok: true, files: [] }
  const { data, error } = await supabase.storage
    .from(BRAND_DOC_BUCKET).createSignedUrls(docs.map(d => d.storage_path), BRAND_DOC_URL_TTL_SECONDS)
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not open those files.' }
  return {
    ok: true,
    files: data.flatMap((s, i) => (s.signedUrl ? [{ name: docs[i].file_name, url: s.signedUrl }] : [])),
  }
}

// ── Project briefs ────────────────────────────────────────────────────────
//
// The client's brief files on a project. Same two-step upload as brand
// documents, for the same reason: a brief is 1-50MB and a Server Action body
// is capped at 1MB. The browser uploads to a signed URL; these actions only
// see a path and a few hundred bytes of metadata.
//
// The AI read is NOT here — see app/api/project-briefs/[briefId]/read. Server
// Actions from one page run one at a time, and a four-minute read inside one
// would freeze every other button on the project page.

const BRIEF_URL_TTL_SECONDS = 900          // PDF viewers range-request while scrolling; see BRAND_DOC_URL_TTL_SECONDS

type SignedUpload = { path: string; token: string }

function revalidateBriefPaths(projectId: string, brandId: string) {
  revalidatePath(`/preview/project/${projectId}`)
  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
}

/** Deletes every object in each brief's folder. Logs, never throws: callers have already removed or are removing the rows. */

export async function createProjectBriefUploadUrl(
  projectId: string,
  contentType: string,
  byteSize: number,
): Promise<{ ok: true; briefId: string; path: string; token: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(projectId)) return { ok: false, error: 'Unknown project.' }
  const spec = BRIEF_TYPES[contentType]
  if (!spec) return { ok: false, error: 'A brief can be a PDF, PowerPoint (.pptx), Word (.docx), .txt, or a PNG/JPG/WebP image.' }
  if (!Number.isFinite(byteSize) || byteSize <= 0) return { ok: false, error: 'That file is empty.' }
  if (byteSize > MAX_BRIEF_BYTES) {
    return { ok: false, error: `That file is ${(byteSize / 1048576).toFixed(1)}MB — the limit is ${MAX_BRIEF_BYTES / 1048576}MB.` }
  }

  const { data: project } = await supabase.from('projects').select('id').eq('id', projectId).maybeSingle()
  if (!project) return { ok: false, error: 'That project no longer exists.' }

  // Minted here, before the row exists, so the folder can be named after the
  // brief. attachProjectBrief inserts the row with exactly this id.
  const briefId = crypto.randomUUID()
  const path = briefSourcePath(projectId, briefId, spec.ext)

  const { data, error } = await supabase.storage.from(BRIEF_BUCKET).createSignedUploadUrl(path)
  if (error || !data) {
    const msg = /not found|bucket/i.test(error?.message ?? '')
      ? 'The project-briefs bucket does not exist yet — run 20260917_add_project_briefs.sql.'
      : error?.message ?? 'Could not start the upload.'
    return { ok: false, error: msg }
  }
  return { ok: true, briefId, path: data.path, token: data.token }
}

// Primitives only. The moment this takes a File or FormData, the 1MB cap is back.
export async function attachProjectBrief(
  projectId: string,
  brandId: string,
  input: { briefId: string; path: string; fileName: string; contentType: string; byteSize: number; track?: 'creative' | 'lp' },
): Promise<{ ok: true; briefId: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(projectId) || !isUuid(input.briefId)) return { ok: false, error: 'Unknown project.' }
  const spec = BRIEF_TYPES[input.contentType]
  if (!spec) return { ok: false, error: 'That file type is not accepted.' }
  // Exact match, not a prefix: the path can only be the one we minted.
  if (input.path !== briefSourcePath(projectId, input.briefId, spec.ext)) {
    return { ok: false, error: 'That upload does not belong to this project.' }
  }
  if (!Number.isFinite(input.byteSize) || input.byteSize <= 0 || input.byteSize > MAX_BRIEF_BYTES) {
    return { ok: false, error: 'That file is outside the size limit.' }
  }

  // By email, not id: profiles.id is not reliably the auth uid here.
  const { data: prof } = await supabase
    .from('profiles').select('full_name').ilike('email', user.email ?? '').maybeSingle()
  const uploadedByName = (prof as { full_name: string | null } | null)?.full_name || user.email || 'Unknown'

  const { error } = await supabase.from('project_briefs').insert({
    id: input.briefId,
    project_id: projectId,
    storage_path: input.path,
    file_name: safeBriefName(input.fileName, input.contentType),
    mime_type: input.contentType,
    byte_size: Math.round(input.byteSize),
    uploaded_by: user.id,
    uploaded_by_name: uploadedByName,
    // Only written for an LP brief, so creative uploads keep working on a DB
    // that predates the track column.
    ...(input.track === 'lp' ? { track: 'lp' } : {}),
  })
  if (error) {
    if (error.code === '42P01') return { ok: false, error: 'Project briefs are not set up yet — run 20260917_add_project_briefs.sql.' }
    if (input.track === 'lp' && /track/.test(error.message)) return { ok: false, error: 'LP briefs are not set up yet — run 20261023_project_briefs_track.sql.' }
    return { ok: false, error: `Could not save that brief: ${error.message}` }
  }

  revalidateBriefPaths(projectId, brandId)
  return { ok: true, briefId: input.briefId }
}

// Signed upload slots for the PDF page previews the browser draws.
export async function createProjectBriefImageUploadUrls(
  briefId: string,
  pages: number[],
  ext: 'webp' | 'jpg',
): Promise<{ ok: true; uploads: { n: number; full: SignedUpload; thumb: SignedUpload }[] } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(briefId)) return { ok: false, error: 'Unknown brief.' }
  if (ext !== 'webp' && ext !== 'jpg') return { ok: false, error: 'Unsupported preview format.' }
  const ns = Array.from(new Set(pages)).filter(n => Number.isInteger(n) && n >= 1 && n <= MAX_PDF_PREVIEW_PAGES)
  if (!ns.length) return { ok: false, error: 'No pages to preview.' }

  const { data: row } = await supabase.from('project_briefs').select('project_id, mime_type').eq('id', briefId).maybeSingle()
  if (!row) return { ok: false, error: 'That brief is no longer here.' }
  const brief = row as { project_id: string; mime_type: string }
  if (brief.mime_type !== 'application/pdf') return { ok: false, error: 'Page previews are made for PDFs only.' }

  const bucket = supabase.storage.from(BRIEF_BUCKET)
  // upsert: previews are re-made in place after a failure or by a second editor.
  const sign = async (path: string): Promise<SignedUpload> => {
    const { data, error } = await bucket.createSignedUploadUrl(path, { upsert: true })
    if (error || !data) throw new Error(error?.message ?? 'Could not sign an upload.')
    return { path: data.path, token: data.token }
  }
  try {
    const uploads: { n: number; full: SignedUpload; thumb: SignedUpload }[] = []
    for (let i = 0; i < ns.length; i += 10) {
      uploads.push(...await Promise.all(ns.slice(i, i + 10).map(async n => ({
        n,
        full: await sign(briefImagePath(brief.project_id, briefId, n, 'full', ext)),
        thumb: await sign(briefImagePath(brief.project_id, briefId, n, 'thumb', ext)),
      }))))
    }
    return { ok: true, uploads }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Could not prepare the preview upload.' }
  }
}

// Records what the browser drew. Paths are rebuilt HERE from page numbers and
// kept only if both files really exist — the browser's word is not proof.
export async function saveProjectBriefPreviews(
  briefId: string,
  projectId: string,
  brandId: string,
  result:
    | { ok: true; pageCount: number; ext: 'webp' | 'jpg'; pages: { n: number; w: number; h: number }[] }
    | { ok: false; error: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(briefId) || !isUuid(projectId)) return { ok: false, error: 'Unknown brief.' }
  const { data: row, error: rowErr } = await supabase.from('project_briefs').select('project_id, mime_type').eq('id', briefId).maybeSingle()
  if (rowErr) return { ok: false, error: `Could not check the brief: ${rowErr.message}` }
  if (!row) {
    // Removed while this tab was still uploading pages. Those pages have no row
    // to point at; take them back. No row with this id exists, so nothing live
    // is in the folder.
    await removeBriefFolder(supabase, projectId, briefId)
    return { ok: false, error: 'That brief was removed while its previews were being made.' }
  }
  const brief = row as { project_id: string; mime_type: string }
  if (brief.project_id !== projectId) return { ok: false, error: 'Unknown brief.' }
  if (brief.mime_type !== 'application/pdf') return { ok: false, error: 'Page previews are made for PDFs only.' }

  if (!result.ok) {
    await supabase.from('project_briefs')
      .update({ images_status: 'failed', images_note: String(result.error).slice(0, 300) })
      .eq('id', briefId)
    revalidateBriefPaths(brief.project_id, brandId)
    return { ok: true }
  }
  const ext = result.ext === 'jpg' ? 'jpg' : 'webp'

  const folder = `${brief.project_id}/${briefId}`
  const { data: objects, error: listErr } = await supabase.storage.from(BRIEF_BUCKET).list(folder, { limit: 1000 })
  if (listErr) return { ok: false, error: `Could not check the previews: ${listErr.message}` }
  const have = new Set((objects ?? []).map(o => `${folder}/${o.name}`))

  const images: BriefImage[] = result.pages
    .filter(p => Number.isInteger(p.n) && p.n >= 1 && p.n <= MAX_PDF_PREVIEW_PAGES)
    .map(p => ({
      n: p.n, page: p.n, source: 'pdf-page' as const,
      full: briefImagePath(brief.project_id, briefId, p.n, 'full', ext),
      thumb: briefImagePath(brief.project_id, briefId, p.n, 'thumb', ext),
      w: Math.max(0, Math.round(p.w)), h: Math.max(0, Math.round(p.h)),
    }))
    .filter(im => have.has(im.full) && have.has(im.thumb))
    .sort((a, b) => a.n - b.n)

  const pageCount = Number.isInteger(result.pageCount) && result.pageCount > 0 ? result.pageCount : null
  const { error } = await supabase.from('project_briefs').update({
    images,
    images_status: images.length ? 'done' : 'failed',
    images_note: images.length ? null : 'No page previews were saved. Try Make page previews again.',
    page_count: pageCount,
  }).eq('id', briefId)
  if (error) return { ok: false, error: `Could not save the previews: ${error.message}` }

  revalidateBriefPaths(brief.project_id, brandId)
  return { ok: true }
}

// Signed on click, filtered by project too: an id alone must not open another project's brief.
export async function getProjectBriefUrl(
  briefId: string,
  projectId: string,
  mode: 'view' | 'download',
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(briefId) || !isUuid(projectId)) return { ok: false, error: 'Unknown brief.' }
  const { data: row } = await supabase
    .from('project_briefs').select('storage_path, file_name')
    .eq('id', briefId).eq('project_id', projectId).maybeSingle()
  if (!row) return { ok: false, error: 'That brief is no longer here.' }
  const doc = row as { storage_path: string; file_name: string }

  const { data, error } = await supabase.storage.from(BRIEF_BUCKET).createSignedUrl(
    doc.storage_path,
    BRIEF_URL_TTL_SECONDS,
    mode === 'download' ? { download: asciiDocName(doc.file_name) } : undefined,
  )
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not open that brief.' }
  return { ok: true, url: data.signedUrl }
}

// Every preview of one brief, signed in ONE request when its panel opens.
export async function getProjectBriefImageUrls(
  briefId: string,
  projectId: string,
): Promise<{ ok: true; urls: Record<string, string> } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(briefId) || !isUuid(projectId)) return { ok: false, error: 'Unknown brief.' }
  const { data: row } = await supabase
    .from('project_briefs').select('images').eq('id', briefId).eq('project_id', projectId).maybeSingle()
  if (!row) return { ok: false, error: 'That brief is no longer here.' }

  const prefix = `${projectId}/${briefId}/`
  const paths = readBriefImages((row as { images: unknown }).images)
    .flatMap(i => [i.full, i.thumb])
    .filter(p => p.startsWith(prefix))
  if (!paths.length) return { ok: true, urls: {} }

  const { data, error } = await supabase.storage.from(BRIEF_BUCKET).createSignedUrls(paths, BRIEF_IMAGE_URL_TTL_SECONDS)
  if (error) return { ok: false, error: error.message }
  const urls: Record<string, string> = {}
  for (const d of data ?? []) if (d.path && d.signedUrl && !d.error) urls[d.path] = d.signedUrl
  return { ok: true, urls }
}

// Row first, objects second; a failed object delete does not fail the action
// (same reasoning as removeBrandDocument).
export async function removeProjectBrief(
  briefId: string,
  projectId: string,
  brandId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  if (!isUuid(briefId) || !isUuid(projectId)) return { ok: false, error: 'Unknown brief.' }
  const { data: row } = await supabase
    .from('project_briefs').select('id').eq('id', briefId).eq('project_id', projectId).maybeSingle()
  if (!row) return { ok: false, error: 'That brief is already gone.' }

  const { error } = await supabase.from('project_briefs').delete().eq('id', briefId).eq('project_id', projectId)
  if (error) return { ok: false, error: `Could not remove it: ${error.message}` }

  await removeBriefFolder(supabase, projectId, briefId)
  revalidateBriefPaths(projectId, brandId)
  return { ok: true }
}

// "+ Deck" and "Add N to Copy deck" on the brief card and page viewer.
//
// Lines go in exactly as the brief wrote them and unapproved: nothing is written
// to copy_approvals, so they arrive "not yet looked at" like any typed line. The
// deck is read fresh and merged here instead of the browser sending whole
// arrays, because saveProjectCopy writes all three columns from the browser's
// copy and a card opened before someone else's edit would wipe it. Server
// Actions from one page run one at a time, so two quick clicks cannot
// interleave their read and write.
export async function addBriefLinesToCopyDeck(
  projectId: string,
  brandId: string,
  lines: { column: DeckColumn; text: string }[],
): Promise<
  | { ok: true; added: string[]; skipped: { text: string; reason: DeckSkipReason }[] }
  | { ok: false; error: string }
> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) return { ok: false, error: 'Not authorized.' }

  if (!isUuid(projectId)) return { ok: false, error: 'Unknown project.' }
  if (!isUuid(brandId)) return { ok: false, error: 'Unknown brand.' }
  const checked = checkDeckLines(lines)
  if (!checked.ok) return checked

  const [{ data: row, error: rowErr }, { data: brandRow, error: brandErr }] = await Promise.all([
    supabase.from('projects').select('brand_id, ad_headlines, ad_subcopies, ad_eyebrows').eq('id', projectId).maybeSingle(),
    supabase.from('brands').select('name').eq('id', brandId).maybeSingle(),
  ])
  if (rowErr) return { ok: false, error: `Could not read the project: ${rowErr.message}` }
  const project = row as ({ brand_id: string } & Record<DeckColumn, unknown>) | null
  if (!project || project.brand_id !== brandId) return { ok: false, error: 'That project could not be found.' }
  // Fails closed: without the brand's name there is no telling whether it is in hypercare.
  if (brandErr || !brandRow) return { ok: false, error: 'That brand could not be found.' }

  // Same gate as generateProjectCopy. The card hides "+ Deck" for these brands;
  // this is what holds when the action is called some other way.
  const { hypercareFor, hypercareCopyMessage } = await import('@/lib/hypercare')
  const rule = hypercareFor((brandRow as { name: string | null }).name)
  if (rule) return { ok: false, error: hypercareCopyMessage(rule) }

  const plan = planDeckAdditions(project, checked.lines)
  if (!plan.added.length) return { ok: true, added: [], skipped: plan.skipped }

  // .select() so a write that RLS quietly filtered to zero rows is not reported
  // on the card as "Added 3 lines".
  const { data: updated, error } = await supabase
    .from('projects')
    .update(plan.columns)
    .eq('id', projectId)
    .eq('brand_id', brandId)
    .select('id')
  if (error) return { ok: false, error: `Could not add to the copy deck: ${error.message}` }
  if (!updated?.length) return { ok: false, error: 'Could not add to the copy deck: the project was not updated.' }

  revalidateBriefPaths(projectId, brandId)
  return { ok: true, added: plan.added, skipped: plan.skipped }
}


// ── Revision upload, in two steps, because the bytes must not go through us ──
//
// uploadAssetRevision took the File through a Server Action. Next caps a Server
// Action body at 1MB by default and Vercel caps a function request at 4.5MB, but
// the creatives are median 1.81MB and reach 8.6MB — 191 of the last 200 exceed
// 1MB. So almost every upload failed, which is what "a bunch of errors" was.
//
// Raising the Next limit only moves the wall to 4.5MB, which the p90 already
// brushes. Instead the browser uploads STRAIGHT to Supabase Storage with a
// short-lived signed URL, and the server only ever sees the resulting path.
// There is then no size ceiling of ours at all.

export async function createRevisionUploadUrl(
  assetId: string,
  contentType: string,
): Promise<
  | { ok: true; path: string; token: string; posterPath: string | null; posterToken: string | null }
  | { ok: false; error: string }
> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { VIDEO_TYPES } = await import('@/lib/creative-media')
  const video = contentType in VIDEO_TYPES
  if (!video && !contentType.startsWith('image/')) return { ok: false, error: 'That is not an image or a video (MP4, MOV, WebM).' }

  // A fix replaces like with like: an .mp4 on an image creative is a broken
  // picture in every viewer, and a still on a video creative stops it playing.
  const { data: target } = await supabase.from('creative_assets').select('media_type').eq('id', assetId).maybeSingle()
  const isVideoAsset = (target as { media_type?: string } | null)?.media_type === 'video'
  if (video !== isVideoAsset) {
    return { ok: false, error: isVideoAsset ? 'This creative is a video — upload the revised video.' : 'This creative is an image — upload the revised image.' }
  }

  const ext = video ? VIDEO_TYPES[contentType]
    : contentType === 'image/png' ? 'png'
    : contentType === 'image/webp' ? 'webp'
    : contentType === 'image/gif' ? 'gif' : 'jpg'
  // Same folder the old path used, so nothing that reads revisions/ changes.
  const path = `revisions/${assetId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

  const { data, error } = await supabase.storage.from('project-images').createSignedUploadUrl(path)
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not start the upload.' }

  // A video also gets a slot for its still frame, minted in the same round trip.
  // Without one every viewer kept showing Drive's poster of the ORIGINAL, so a
  // re-cut ad looked untouched (see migration 20261103_video_revision_posters).
  // The browser grabs the frame; a failure there just leaves this slot empty.
  let posterPath: string | null = null
  let posterToken: string | null = null
  if (video) {
    const poster = await supabase.storage.from('project-images').createSignedUploadUrl(`${path}.poster.jpg`)
    if (poster.data) { posterPath = poster.data.path; posterToken = poster.data.token }
    else console.error('[createRevisionUploadUrl] no poster slot', assetId, poster.error?.message)
  }
  return { ok: true, path: data.path, token: data.token, posterPath, posterToken }
}

// Second half: the file is already in storage, so this only records it.
export async function attachRevisionUpload(
  assetId: string,
  path: string,
  projectId: string,
  brandId: string,
  /** The still uploaded beside a video, when the browser managed to grab one. */
  posterPath?: string | null,
): Promise<{ ok: true; revisionNumber: number | null } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // The path is minted by createRevisionUploadUrl above; check it anyway, since
  // this argument arrives from the browser.
  if (!path.startsWith(`revisions/${assetId}-`)) return { ok: false, error: 'That upload does not belong to this creative.' }
  // Minted as `${path}.poster.jpg` above, so the same check covers it.
  if (posterPath && posterPath !== `${path}.poster.jpg`) return { ok: false, error: 'That still does not belong to this upload.' }

  const { data: { publicUrl } } = supabase.storage.from('project-images').getPublicUrl(path)
  const posterUrl = posterPath
    ? supabase.storage.from('project-images').getPublicUrl(posterPath).data.publicUrl
    : null

  // published_url advances with the revision. Holding it back until
  // someone pressed "send" is exactly what left a client sitting on an ad
  // the editor had already fixed (Bather US, 27 Aug).
  //
  // client_visible is deliberately NOT touched. This decides WHICH version
  // a client sees, never WHETHER they see it — so nothing reaches anyone
  // who was not already being shown this ad. To pin an older version
  // anyway, use "Show client this" on the version row.
  const { data: priorRow } = await supabase
    .from('creative_assets').select('status').eq('id', assetId).single()

      // The client signed off on the OLD picture. Moving the image out from
  // under a recorded approval would leave a green "✓ Approved" beside a
  // file they have never seen, and the approved-only zip would ship it to
  // a media buyer. Send it back for re-approval instead.
  const patch: Record<string, unknown> = {
    revision_url: publicUrl,
    published_url: publicUrl,
    // Written even when it is null: the LAST revision's still must not be left
    // standing in front of this one. Null falls back to Drive's poster, which
    // is merely stale, where a wrong still is a lie about what the ad says.
    revision_poster_url: posterUrl,
    revision_created_at: new Date().toISOString(),
  }
  if ((priorRow as { status?: string } | null)?.status === 'approved') patch.status = 'pending'

  const { error } = await supabase
    .from('creative_assets')
    .update(patch)
    .eq('id', assetId)
  if (error) return { ok: false, error: `Failed to attach revision: ${error.message}` }

  const { recordAssetRevision } = await import('@/lib/revisions')
  const revisionNumber = await recordAssetRevision(supabase, {
    assetId, imageUrl: publicUrl, posterUrl, prompt: null, createdBy: user.email ?? null,
  })

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/preview/project/${projectId}`)
  // The internal review screen reads the same rows and was the one surface this
  // action left stale — it is where a replacement cut is actually judged.
  revalidatePath(`/brands/${brandId}/projects/${projectId}/internal-review`)
  return { ok: true, revisionNumber }
}


// ── The brand context thread ────────────────────────────────────────────────
//
// Brand-level, so what one editor learns is there for whoever picks the brand up
// next — including on projects that do not exist yet.

export async function addBrandComment(
  brandId: string,
  content: string,
  projectId?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const text = content.trim()
  if (!text) return { ok: false, error: 'Nothing to post.' }

  const { getCachedProfiles } = await import('@/lib/profiles')
  const profiles = await getCachedProfiles()
  const me = profiles.find(x => x.email.toLowerCase() === (user.email ?? '').toLowerCase())

  const { error } = await supabase.from('brand_comments').insert({
    brand_id: brandId,
    // Stored, not joined: the name as it was when written. A join would rewrite
    // history on a rename and lose the author entirely if they leave.
    author_name: me?.full_name || user.email || 'Unknown',
    author_id: user.id,
    content: text,
  })
  if (error) return { ok: false, error: `Could not post: ${error.message}` }

  revalidatePath(`/brands/${brandId}`)
  if (projectId) revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return { ok: true }
}

export async function deleteBrandComment(
  commentId: string,
  brandId: string,
  projectId?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  // Your own posts only. Everyone in this app has full edit rights, so without
  // this anyone could quietly remove a colleague's warning about a client.
  const { data: row } = await supabase
    .from('brand_comments').select('author_id').eq('id', commentId).single()
  if (!row) return { ok: false, error: 'That note is already gone.' }
  if ((row as { author_id: string | null }).author_id !== user.id) {
    return { ok: false, error: 'You can only delete your own notes.' }
  }

  const { error } = await supabase.from('brand_comments').delete().eq('id', commentId)
  if (error) return { ok: false, error: `Could not delete: ${error.message}` }

  revalidatePath(`/brands/${brandId}`)
  if (projectId) revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return { ok: true }
}

// Same rule as deleteBrandComment: your own posts only.
export async function editBrandComment(
  commentId: string,
  brandId: string,
  content: string,
  projectId?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const text = content.trim()
  if (!text) return { ok: false, error: 'A note cannot be empty.' }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const { data: row } = await supabase
    .from('brand_comments').select('author_id').eq('id', commentId).single()
  if (!row) return { ok: false, error: 'That note is already gone.' }
  if ((row as { author_id: string | null }).author_id !== user.id) {
    return { ok: false, error: 'You can only edit your own notes.' }
  }

  // brand_comments RLS is FOR ALL TO authenticated, so unlike project_comments
  // this UPDATE lands through the user-session client.
  const { error } = await supabase
    .from('brand_comments')
    .update({ content: text, edited_at: new Date().toISOString() })
    .eq('id', commentId)
  if (error) return { ok: false, error: error.message }

  revalidatePath(`/brands/${brandId}`)
  if (projectId) revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  return { ok: true }
}


// Take a completed project back into the flow.
//
// markProjectComplete had no inverse. is_complete was written once and after
// that both stage rails were disabled, the edit form was hidden and nothing on
// the project could move — 22 of 68 projects are in that state. A client coming
// back a week later with one more change had nowhere to go but a new project.
//
// Reopening does NOT try to guess where the work should resume. It clears the
// flag and puts the named track back to internal_review, which is where a
// revisit starts: someone has to look at it before it goes out again. The other
// track is left at whatever it was, because reopening the creatives says nothing
// about the landing page.
export async function reopenProject(
  projectId: string,
  brandId: string,
  track: 'lp_stage' | 'creatives_stage' = 'creatives_stage',
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const prev = eventsEnabled()
    ? (await supabase.from('projects').select('lp_stage, creatives_stage, marketing_moment').eq('id', projectId).single()).data
    : null

  const { error } = await supabase
    .from('projects')
    .update({ is_complete: false, [track]: 'internal_review' })
    .eq('id', projectId)
  if (error) throw new Error(error.message)

  // Logged like any other stage move, so the reopen is visible in the timeline
  // rather than the project silently un-completing itself.
  if (prev) {
    await logEvents([{
      event_type: 'stage_changed',
      card_kind: 'production',
      card_id: projectId,
      brand_id: brandId,
      track: track === 'lp_stage' ? 'lp' : 'creative',
      from_stage: (prev as Record<string, string>)[track] ?? 'live',
      to_stage: 'internal_review',
      ...actorFromUser(user),
    }])
  }

  revalidatePath(`/brands/${brandId}/projects/${projectId}`)
  revalidatePath(`/preview/project/${projectId}`)
  revalidatePath('/')
}

// ── Duplicate a project ─────────────────────────────────────────────────────
//
// "Everything exactly the same, including all the links" — the brief, the
// offer, products, competitors, top performers, asset folders, the copy deck,
// every link field, the reference images, the editors and the journey.
//
// What is deliberately NOT carried over, and why each one would be wrong:
//
//   share_token           The client review link. Shared between two projects,
//                         one token would resolve to whichever the page found
//                         first — a client reviewing the wrong set.
//   moment_code           Unique index, and a code that matched another project
//                         would merge two moments in every report built on it.
//                         Re-minted from the duplicate's own name.
//   source_offer_card_id  The approved offer points back 1:1 at the ORIGINAL.
//   stages, approvals,    Starts at brief (Roberto, 15 Sep). A copy has not
//   is_complete, lock     been reviewed, approved or signed off by anyone.
//   copy_approvals        The tick log records who approved which line ON THE
//                         ORIGINAL; carried over it would claim sign-offs that
//                         never happened here.
//
// And whole child tables that stay behind:
//
//   creative_assets       Their approvals, visibility, revisions and comments are
//                         the original's review history. Copied into a project
//                         at brief they would be approved and client-visible on
//                         a project nobody has reviewed. drive_folder_url IS
//                         copied, so one Sync pulls the files in fresh.
//   project_comments      The conversation belongs to the original.
//   tracked_campaigns     Copying them double-counts Meta results in every
//                         report.
//
// project_images ARE copied: reference images are brief, not work. Safe because
// deleting a project's images only removes rows, never the stored file — so the
// two projects can point at the same objects without one breaking the other.

const DUPLICATE_OMIT = new Set([
  'id', 'created_at', 'created_by',
  'share_token', 'moment_code', 'source_offer_card_id',
  'lp_stage', 'creatives_stage', 'is_complete',
  'client_approved', 'lp_approved', 'creatives_approved', 'needs_revisions',
  'offer_locked', 'offer_locked_at', 'offer_locked_by',
  'copy_approvals',
])

export async function duplicateProject(
  projectId: string,
  brandId: string,
): Promise<{ ok: true; id: string; href: string } | { ok: false; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')
  if (!(await canEdit(user.email))) throw new Error('Not authorized.')

  const [{ data: src, error: srcErr }, { data: brandRow }] = await Promise.all([
    supabase.from('projects').select('*').eq('id', projectId).eq('brand_id', brandId).single(),
    supabase.from('brands').select('name').eq('id', brandId).single(),
  ])
  if (srcErr || !src) return { ok: false, error: 'That project could not be found.' }
  const brandName = (brandRow as { name: string } | null)?.name ?? ''
  const source = src as Record<string, unknown>

  // Every column the table has, minus the omit list. Built from the row rather
  // than a hand-kept list, so a column added next month is copied by default
  // instead of silently dropped.
  const base: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(source)) if (!DUPLICATE_OMIT.has(k)) base[k] = v

  // A fresh start.
  Object.assign(base, {
    created_by: user.id,
    lp_stage: 'brief',
    creatives_stage: 'brief',
    is_complete: false,
    client_approved: false,
    lp_approved: false,
    creatives_approved: false,
    needs_revisions: false,
    offer_locked: false,
    offer_locked_at: null,
    offer_locked_by: null,
    // NULL, not []: the column is CHECK'd to be a JSON object, and
    // readCopyApprovals already reads NULL as "no verdicts". [] fails the
    // constraint and the whole duplicate is rejected.
    copy_approvals: null,
  })

  // Find an unused name: "X (copy)", then "X (copy 2)"... Two identically named
  // projects on one brand are indistinguishable in every list, and the name
  // also feeds the moment code, so a distinct name is what keeps that unique.
  const originalName = String(source.name ?? 'Untitled')
  const { data: siblings } = await supabase.from('projects').select('name').eq('brand_id', brandId)
  const taken = new Set(((siblings ?? []) as { name: string }[]).map(r => r.name))

  // The code gets a version letter (B, C, D…) rather than relying on the name
  // to differ: offerCode strips everything after the month and year, so the
  // "(copy)" suffix never reaches the code and the unique index rejected every
  // duplicate. Caught by inserting a real copy, not by the build.
  const VARIANTS = 'BCDEFGHJ'

  let newId: string | null = null
  let lastErr = ''
  for (let n = 1; n <= VARIANTS.length && !newId; n++) {
    const name = n === 1 ? `${originalName} (copy)` : `${originalName} (copy ${n})`
    if (taken.has(name)) continue
    const row = {
      ...base,
      name,
      moment_code: momentCode(brandName, name, (source.due_date as string | null) ?? null, VARIANTS[n - 1]),
    }
    const { data: ins, error } = await supabase.from('projects').insert(row).select('id').single()
    if (!error && ins) { newId = (ins as { id: string }).id; break }
    lastErr = error?.message ?? 'no row returned'
    // 23505 = a unique index (the moment code) — try the next name. Anything
    // else is a real failure and retrying will not fix it.
    if ((error as { code?: string } | null)?.code !== '23505') break
  }
  if (!newId) return { ok: false, error: `Could not duplicate: ${lastErr}` }

  // Briefs are deliberately NOT copied. A copied row would point at the same
  // stored file, and removing the brief from either project would delete the
  // other project's file. A duplicate starts with no brief files.
  // Reference images, pointing at the same stored files.
  const { data: imgs } = await supabase
    .from('project_images').select('storage_path, storage_url').eq('project_id', projectId)
  if (imgs && imgs.length) {
    const { error: imgErr } = await supabase.from('project_images').insert(
      (imgs as { storage_path: string; storage_url: string }[])
        .map(i => ({ project_id: newId, storage_path: i.storage_path, storage_url: i.storage_url })),
    )
    // The project exists either way; missing images are recoverable by hand,
    // a thrown error here would leave a duplicate the user thinks failed.
    if (imgErr) console.error('[duplicateProject] images not copied:', imgErr.message)
  }

  revalidatePath(`/brands/${brandId}`)
  return { ok: true, id: newId, href: `/brands/${brandId}/projects/${newId}` }
}
