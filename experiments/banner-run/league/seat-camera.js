import { renderPOV } from './pov.js'

// Every asynchronous decode belongs to one seat and decision. Scrubbing cancels stale paints.
export async function paintSeat(canvas, label, observation, receipt, loading, generation) {
  const image = receipt?.image
  const key = [
    generation,
    observation.id,
    observation.tick,
    loading ? 'loading' : image?.sha256 || 'observation',
  ].join(':')
  if (canvas.dataset.frameKey === key) return
  canvas.dataset.frameKey = key
  canvas.dataset.source = 'loading'
  canvas.dataset.seat = observation.id
  canvas.dataset.tick = observation.tick
  const ctx = canvas.getContext('2d')
  canvas.width = image?.width || 320
  canvas.height = image?.height || 200
  ctx.fillStyle = '#28433d'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  label.textContent = 'Loading recorded view…'
  if (loading) return
  if (!image?.pngBase64) {
    const { width, height, pixels } = renderPOV(observation)
    canvas.width = width
    canvas.height = height
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0)
    canvas.dataset.source = 'observation'
    label.textContent = 'Rendered from the recorded seat observation'
    return
  }
  try {
    const bytes = Uint8Array.from(atob(image.pngBase64), (c) => c.charCodeAt(0))
    if (globalThis.crypto?.subtle && image.sha256) {
      const hashed = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const computed = Array.from(hashed, (x) => x.toString(16).padStart(2, '0')).join('')
      if (computed !== image.sha256) throw Error('image checksum differs')
    }
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    if (canvas.dataset.frameKey === key) {
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      ctx.drawImage(bitmap, 0, 0)
      canvas.dataset.source = 'attachment'
      label.textContent = 'Original image attached to this model decision'
    }
    bitmap.close()
  } catch (error) {
    if (canvas.dataset.frameKey !== key) return
    canvas.dataset.source = 'error'
    label.textContent = 'Recorded image unavailable · ' + error.message
  }
}
