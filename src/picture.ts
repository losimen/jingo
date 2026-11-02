import type { RgbaImage } from './sstv/image'
import { HEIGHT, WIDTH } from './sstv/robot36'

/** Crops a picture file to fill the 320 by 240 frame. */
export async function pictureFromFile(file: File): Promise<RgbaImage> {
  const bitmap = await createImageBitmap(file)

  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Canvas is not available')

  const scale = Math.max(WIDTH / bitmap.width, HEIGHT / bitmap.height)
  const width = bitmap.width * scale
  const height = bitmap.height * scale
  context.fillStyle = '#fff'
  context.fillRect(0, 0, WIDTH, HEIGHT)
  context.drawImage(bitmap, (WIDTH - width) / 2, (HEIGHT - height) / 2, width, height)
  bitmap.close()

  return { width: WIDTH, height: HEIGHT, data: context.getImageData(0, 0, WIDTH, HEIGHT).data }
}
