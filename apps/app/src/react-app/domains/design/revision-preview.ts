import {render, type Design} from './render'
import type {AnnotationState} from './revision-plan'

async function load(src:string) {
  if (!src) return
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(src)) throw Error('不支持的图片格式')
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

export function shade(canvas:HTMLCanvasElement, doc:Design, image:HTMLImageElement, points:AnnotationState['notes']) {
  const {width,height} = doc
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d')!
  // Match render's center-cover crop, before its layout shading and foreground layers.
  const scale = Math.max(width/image.naturalWidth,height/image.naturalHeight)
  const w = image.naturalWidth*scale, h = image.naturalHeight*scale
  ctx.drawImage(image,(width-w)/2,(height-h)/2,w,h)
  const radius = Math.min(width,height)*0.2
  for (const {x,y} of points) {
    const fade = ctx.createRadialGradient(x,y,0,x,y,radius)
    fade.addColorStop(0,'rgba(0,0,0,.55)'); fade.addColorStop(1,'rgba(0,0,0,0)')
    ctx.fillStyle = fade
    ctx.fillRect(x-radius,y-radius,radius*2,radius*2)
  }
  return canvas.toDataURL('image/png')
}

export async function preview(doc:Design, patch:Partial<Design>, points:AnnotationState['notes'], signal:AbortSignal) {
  let [image,logo] = await Promise.all([load(doc.image),load(doc.logo)])
  signal.throwIfAborted()
  const canvas = document.createElement('canvas')
  if (points.length && image) {
    const src = shade(canvas,doc,image,points)
    image = await load(src)
    signal.throwIfAborted()
    patch = {...patch,image:src}
  }
  const {warnings} = render(canvas,{...doc,...patch},{image,logo})
  return {patch,warnings,url:canvas.toDataURL('image/jpeg',0.88)}
}
