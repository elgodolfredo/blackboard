import { deleteObject, getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage'
import { auth, storage } from './firebase'
import type { Task, TaskAttachment } from './types'

// Keep in sync with storage.rules
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

const MAX_DIMENSION_PX = 1600
const OUTPUT_TYPE = 'image/webp'
const OUTPUT_QUALITY = 0.85

interface ProcessedImage {
  blob: Blob
  contentType: string
  width?: number
  height?: number
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read image'))
    }
    img.src = url
  })
}

// Downscale and re-encode in the browser. GIFs are uploaded as-is to keep animation.
async function processImage(file: File): Promise<ProcessedImage> {
  if (file.type === 'image/gif') {
    return { blob: file, contentType: file.type }
  }

  const img = await loadImage(file)
  const scale = Math.min(1, MAX_DIMENSION_PX / Math.max(img.naturalWidth, img.naturalHeight))
  const width = Math.round(img.naturalWidth * scale)
  const height = Math.round(img.naturalHeight * scale)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return { blob: file, contentType: file.type, width: img.naturalWidth, height: img.naturalHeight }
  ctx.drawImage(img, 0, 0, width, height)

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, OUTPUT_TYPE, OUTPUT_QUALITY)
  )
  // Fall back to the original if encoding failed or made it bigger without resizing
  if (!blob || (scale === 1 && blob.size >= file.size)) {
    return { blob: file, contentType: file.type, width: img.naturalWidth, height: img.naturalHeight }
  }
  return { blob, contentType: blob.type || OUTPUT_TYPE, width, height }
}

export function validateImage(file: File): string | null {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return `"${file.name}": unsupported format (use PNG, JPEG, WebP or GIF)`
  }
  // Large non-GIF images are shrunk before upload, so only reject absurd sizes here
  if (file.type === 'image/gif' && file.size > MAX_IMAGE_BYTES) {
    return `"${file.name}": GIFs must be under 5 MB`
  }
  if (file.size > 50 * 1024 * 1024) {
    return `"${file.name}": file is too large`
  }
  return null
}

export async function uploadTaskImage(
  boardId: string,
  taskId: string,
  file: File,
  onProgress?: (fraction: number) => void
): Promise<TaskAttachment> {
  const uid = auth.currentUser?.uid
  if (!uid) throw new Error('Not signed in')
  if (!navigator.onLine) throw new Error('You are offline: images cannot be uploaded')

  const error = validateImage(file)
  if (error) throw new Error(error)

  const processed = await processImage(file)
  if (processed.blob.size > MAX_IMAGE_BYTES) {
    throw new Error(`"${file.name}": image is still over 5 MB after compression`)
  }

  const id = crypto.randomUUID()
  const path = `boards/${boardId}/tasks/${taskId}/${id}`
  const objectRef = ref(storage, path)
  const task = uploadBytesResumable(objectRef, processed.blob, {
    contentType: processed.contentType,
    cacheControl: 'private, max-age=31536000, immutable',
    customMetadata: { originalName: file.name, uploadedBy: uid },
  })

  await new Promise<void>((resolve, reject) => {
    task.on(
      'state_changed',
      (snap) => onProgress?.(snap.totalBytes ? snap.bytesTransferred / snap.totalBytes : 0),
      reject,
      () => resolve()
    )
  })

  const url = await getDownloadURL(objectRef)
  return {
    id,
    path,
    url,
    name: file.name,
    contentType: processed.contentType,
    size: processed.blob.size,
    ...(processed.width ? { width: processed.width } : {}),
    ...(processed.height ? { height: processed.height } : {}),
    uploadedBy: uid,
    createdAt: Date.now(),
  }
}

export async function deleteTaskImage(path: string): Promise<void> {
  try {
    await deleteObject(ref(storage, path))
  } catch (err) {
    // Already gone is fine; anything else leaves an orphan, which is not fatal
    if ((err as { code?: string }).code !== 'storage/object-not-found') {
      console.error(`Failed to delete ${path}:`, err)
    }
  }
}

// Best effort: called after the Firestore write that dropped the references
export async function deleteTaskImages(tasks: Task[]): Promise<void> {
  const paths = tasks.flatMap((t) => t.attachments?.map((a) => a.path) ?? [])
  await Promise.all(paths.map(deleteTaskImage))
}
