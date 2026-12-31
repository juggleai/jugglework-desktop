import { expect, test } from 'bun:test'
import { render, type Design } from '../src/react-app/domains/design/render'
import { combine, editsFor, revisionPage } from '../src/react-app/domains/design/revision-plan'

const doc: Design = {
  title: '让灵感与效\n率', subtitle: '灵感', detail: '', layout: 'center', width: 48, height: 600,
  accent: '#abcdef', background: '#112233', image: '', logo: '', positions: {}, titleSize: 42,
  highlights: ['灵感','效率'].map(text => ({field:'title', text, color:'#ff0000'})),
}

test('灵感、效率跨自动和显式换行标红，居中坐标与其他层保持原样', () => {
  const draws: unknown[] = []
  const ctx = {
    fillStyle: '', textAlign: '', measureText: (s:string) => ({width:s.length * 20}),
    fillText(s:string,x:number) { draws.push([s,this.fillStyle,x,this.textAlign]) },
    createLinearGradient: () => ({addColorStop(){}}), fillRect(){}, beginPath(){}, arc(){}, fill(){}, stroke(){},
  }
  const canvas = {getContext:()=>ctx} as unknown as HTMLCanvasElement
  const result = render(canvas,doc,{})
  expect(draws).toEqual([
    ['让','#fff',4,'left'], ['灵','#ff0000',24,'left'], ['感','#ff0000',4,'left'],
    ['与','#fff',24,'left'], ['效','#ff0000',14,'left'], ['率','#ff0000',14,'left'],
    ['灵感','#fff',24,'center'],
  ])
  expect(result).toEqual(render(canvas,{...doc,highlights:[]},{}))
})

test('只加粗详情里的灵感和效率，保留颜色与居中排版', () => {
  const strokes: string[] = []
  const ctx = {
    strokeStyle: '', measureText: (s:string) => ({width:s.length * 20}),
    strokeText(s:string) { strokes.push(`${s}:${this.strokeStyle}`) },
    save(){}, restore(){}, fillText(){}, createLinearGradient: () => ({addColorStop(){}}),
    fillRect(){}, beginPath(){}, arc(){}, fill(){}, stroke(){},
  }
  const canvas = {getContext:()=>ctx} as unknown as HTMLCanvasElement
  const page = {...doc,width:600,detail:'让灵感与效率一同升起'}
  const highlights = ['灵感','效率'].map(text => ({field:'detail' as const,text,color:'#9933ff',bold:true}))
  expect(render(canvas,{...page,highlights},{})).toEqual(render(canvas,page,{}))
  expect(strokes).toEqual(['灵感:#9933ff','效率:#9933ff'])
  strokes.length = 0
  render(canvas,{...page,highlights:[{field:'detail',text:'灵感',bold:true},{...highlights[1]!,bold:false}]},{})
  expect(strokes).toEqual(['灵感:#fff'])
})

test('改稿保留高亮，允许单独清除并拒绝不安全颜色', () => {
  expect(revisionPage(doc).highlights).toEqual(doc.highlights)
  expect(combine(doc,editsFor(doc,{highlights:[]}))).toEqual({highlights:[]})
  expect(() => editsFor(doc,{highlights:[{field:'title',text:'灵感',color:'url(x)'}]})).toThrow()
})
