'use client'
// Browser side of uploads: bytes go straight to Supabase Storage on a signed
// URL, and the server only records where they landed.

import { createClient } from '@/lib/supabase/client'
import { BRAND_DOC_BUCKET, resolveDocType } from '@/lib/brand-docs'
import { attachBrandFile, brandFileSlot, imageUploadSlot } from './actions'

const MAX_IMAGE = 25 * 1024 * 1024
type Up<T> = ({ ok: true } & T) | { ok: false; error: string }

export async function uploadImage(requestId: string, file: File): Promise<Up<{ path: string; url: string }>> {
  if (file.size > MAX_IMAGE) return { ok: false, error: `${file.name} is over 25MB. Export a smaller one.` }
  const slot = await imageUploadSlot(requestId, file.type)
  if (!slot.ok) return { ok: false, error: `${file.name}: ${slot.error}` }
  const { error } = await createClient().storage.from('project-images').uploadToSignedUrl(slot.path, slot.token, file, { contentType: file.type, cacheControl: '31536000' })
  return error ? { ok: false, error: `${file.name} didn’t upload. Try again.` } : { ok: true, path: slot.path, url: slot.url }
}

export async function uploadBrandFile(brandId: string, kind: string, file: File): Promise<Up<object>> {
  const contentType = resolveDocType(file)
  if (!contentType) return { ok: false, error: 'Use a PDF, Word, PowerPoint, picture, font or .zip file.' }
  const slot = await brandFileSlot(brandId, contentType, file.size)
  if (!slot.ok) return slot
  const { error } = await createClient().storage.from(BRAND_DOC_BUCKET).uploadToSignedUrl(slot.path, slot.token, file, { contentType })
  if (error) return { ok: false, error: `${file.name} didn’t upload. Try again.` }
  return attachBrandFile(brandId, { path: slot.path, fileName: file.name, contentType, byteSize: file.size, kind })
}

export async function imageSize(file: File): Promise<{ width: number; height: number } | null> {
  try { const b = await createImageBitmap(file); const s = { width: b.width, height: b.height }; b.close(); return s } catch { return null }
}
