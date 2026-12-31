import { validHighlights, type Design, type render } from './render'

type Layer = keyof Design['positions']
export type AnnotationState = {
  active:boolean
  notes:{x:number; y:number; target:Layer | 'background'; text:string}[]
}
type Notes = AnnotationState['notes']
type Page = Omit<Design,'image'|'logo'>
type Changes = Partial<Omit<Page,'width'|'height'>>
type Request = {sessionId:string; model:{providerID:string; modelID:string}; instruction:string; notes:Notes; page:Page}
export type RevisionClient = {
  reviseDesign(workspace:string, body:Request, signal:AbortSignal):Promise<{changes:Changes}>
}
type Boxes = ReturnType<typeof render>['boxes']
export const labels = {title:'标题', subtitle:'副标题', detail:'详情', logo:'Logo', background:'背景'}
const layers = ['title','subtitle','detail','logo'] as const

export function revisionPage(doc:Design):Page {
  const {title,subtitle,detail,layout,width,height,accent,background,positions,titleSize} = doc
  return {title,subtitle,detail,layout,width,height,accent,background,positions,titleSize,
    ...(doc.highlights && {highlights:doc.highlights})}
}

export function localPlan(doc:Design, boxes:Boxes, instruction:string, notes:Notes) {
  const changes:Changes = {}
  const dark:Notes = []
  const remaining:Notes = []
  function parse(input:string, note?:Notes[number]) {
    const text = input.replace(/\s/g,'').replace(/[。！!]$/,'')
    const size = /^(?:请)?(?:把|将)?(主?标题)?(?:字号)?(放大|增大|大|缩小|小)(?:一点|一些|点)?$/.exec(text)
    if (size && (size[1] || note?.target === 'title')) {
      if (!doc.title.trim()) throw Error('当前页没有标题')
      const delta = size[2]!.includes('大') ? 10 : -10
      changes.titleSize = Math.max(42,Math.min(152,(changes.titleSize ?? doc.titleSize)+delta))
      return true
    }
    if (/^(?:这里|此处|局部|这块)?(?:背景)?(?:调暗|变暗|压暗|暗)(?:一点|一些|点)?$/.test(text)) {
      if (!doc.image) throw Error('局部变暗需要已有背景图片')
      const points = note ? [note] : notes
      if (!points.length) throw Error('请先在画布上标注要变暗的位置')
      for (const point of points) if (!dark.includes(point)) dark.push(point)
      return true
    }
    const move = /^(标题|副标题|详情|logo)?(?:向|往)?([上下左右])移(?:动)?(\d{1,4})(?:px|像素)?$/i.exec(text)
    if (!move) return false
    const layer = move[1] ? layers.find(k => labels[k].toLowerCase() === move[1]!.toLowerCase()) : note?.target
    if (!layer || layer === 'background' || !boxes[layer]) throw Error('请指定画布上已有的文字层或 Logo')
    const {x,y} = changes.positions?.[layer] ?? boxes[layer]
    const n = Number(move[3])
    changes.positions ??= {}
    changes.positions[layer] = {x:x+(move[2]==='左' ? -n : move[2]==='右' ? n : 0), y:y+(move[2]==='上' ? -n : move[2]==='下' ? n : 0)}
    return true
  }
  const remote = instruction.trim() && !parse(instruction) ? instruction.trim() : ''
  for (const note of notes) {
    if (note.text.trim() ? !parse(note.text,note) : !!remote) remaining.push(note)
    else if (!note.text.trim() && !dark.includes(note)) throw Error('请补充空白批注或删除该点')
  }
  return {changes,dark,remaining,remote}
}

export async function askRevision(client:Partial<RevisionClient>, workspace:string, body:Request, signal:AbortSignal) {
  if (!client.reviseDesign || !body.model.modelID) throw Error('此指令需要 AI 改稿，请确认客户端和模型可用')
  const {changes} = await client.reviseDesign(workspace,body,signal)
  signal.throwIfAborted()
  return changes
}

export type Edit = {label:string; patch:Partial<Design>}
export function editsFor(doc:Design, changes:Changes):Edit[] {
  const edits:Edit[] = []
  const {highlights} = changes
  if (highlights !== undefined) {
    if (!validHighlights(highlights)) throw Error('文字高亮修改值无效')
    if (JSON.stringify(highlights) !== JSON.stringify(doc.highlights ?? [])) {
      const summary = highlights.map(h => `${labels[h.field]}「${h.text}」${h.color ?? ''}${h.bold === undefined ? '' : h.bold ? '加粗' : '取消加粗'}`).join('、')
      edits.push({label:`文字高亮：${summary || '清除'}`,patch:{highlights}})
    }
  }
  const fields = {title:'标题',subtitle:'副标题',detail:'详情',accent:'强调色',background:'底色',layout:'对齐',titleSize:'标题字号'}
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const value = changes[key]
    if (value === undefined || value === doc[key]) continue
    const valid = key === 'titleSize' ? typeof value === 'number' && Number.isInteger(value) && value >= 42 && value <= 152
      : key === 'layout' ? value === 'left' || value === 'center'
      : typeof value === 'string' && (key === 'accent' || key === 'background' ? /^#[\da-f]{6}$/i.test(value) : value.length <= (key === 'detail' ? 1024 : 500))
    if (!valid) throw Error(`${fields[key]}修改值无效`)
    const show = (v:string|number) => key === 'layout' ? (v === 'left' ? '左对齐' : '居中') : v || '（空）'
    edits.push({label:`${fields[key]}：${show(doc[key])} → ${show(value)}`,patch:{[key]:value}})
  }
  for (const key of layers) {
    const point = changes.positions?.[key]
    if (!point) continue
    const {x,y} = point
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= doc.width || y >= doc.height) throw Error(`${labels[key]}位置超出画布`)
    const old = doc.positions[key]
    if (old?.x === x && old.y === y) continue
    edits.push({label:`${labels[key]}移至 (${Math.round(x)}, ${Math.round(y)})`,patch:{positions:{[key]:{x,y}}}})
  }
  return edits
}

export function combine(doc:Design, edits:Edit[]) {
  const result:Partial<Design> = {}
  for (const {patch} of edits) {
    const {positions,...fields} = patch
    Object.assign(result,fields)
    if (positions) result.positions = {...(result.positions ?? doc.positions),...positions}
  }
  return result
}
