import { render, type Design } from './render'

export type PlanRequest = {
  sessionId:string; model:{providerID:string;modelID:string}; brief:string; documentText:string
  reference:string; format:'portrait'|'square'|'landscape'
}
export type Plan = Pick<Design,'title'|'subtitle'|'detail'|'accent'|'background'|'titleSize'|'layout'> & { visualPrompt:string }

// Use actual export measurements. Never shorten copy to make a layout fit.
export function fitPlan(doc:Design, plan:Plan, measure:(d:Design)=>ReturnType<typeof render>) {
  const {title,subtitle,detail,accent,background,layout,titleSize} = plan
  const positions = doc.positions.logo ? {logo:doc.positions.logo} : {}
  for (let size = titleSize; ; size = Math.max(42,size-6)) {
    const candidate = {...doc,title,subtitle,detail,accent,background,layout,titleSize:size,positions}
    const {boxes,warnings} = measure(candidate)
    const {logo,...text} = boxes
    const overlaps = logo && Object.values(text).some(b => b && b.x < logo.x+logo.width && logo.x < b.x+b.width && b.y < logo.y+logo.height+32 && logo.y < b.y+b.height)
    if (!warnings.length && !overlaps) return candidate
    if (size === 42) throw Error('内容超出画布或遮挡 Logo，请精简文案、移动 Logo 或换用竖版')
  }
}
