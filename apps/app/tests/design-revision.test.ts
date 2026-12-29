import {expect,test} from 'bun:test'
import {askRevision,combine,editsFor,localPlan,revisionPage} from '../src/react-app/domains/design/revision-plan'
import {shade} from '../src/react-app/domains/design/revision-preview'
import type {Design} from '../src/react-app/domains/design/render'

const doc:Design = {width:1000,height:1000,title:'展览',subtitle:'开幕',detail:'周六',titleSize:90,
  layout:'left',image:'bitmap',logo:'mark',background:'#123456',accent:'#ffffff',positions:{logo:{x:30,y:40}}}
const point = {x:120,y:210,target:'background' as const,text:'这里变暗'}

test('混合批注只转发需要模型的部分，移动从实际图层边界计算',()=>{
  const rewrite = {...point,target:'detail' as const,text:'补充时间'}
  const result = localPlan(doc,{title:{x:80,y:240,width:100,height:120}},'标题放大',[
    point,{...point,target:'title',text:'上移 20px'},rewrite,
  ])
  expect(result.changes).toEqual({titleSize:100,positions:{title:{x:80,y:220}}})
  expect(result.dark).toEqual([point])
  expect(result.remaining).toEqual([rewrite])
  expect(localPlan(doc,{},'不要放大标题',[]).changes).toEqual({})
})

test('局部变暗需要图片和坐标；全局指令可作用于多个点',()=>{
  expect(()=>localPlan({...doc,image:''},{},'',[point])).toThrow('背景图片')
  expect(()=>localPlan(doc,{},'局部变暗',[])).toThrow('标注')
  const points = [point,{...point,x:310,text:''}]
  expect(localPlan(doc,{},'局部变暗',points).dark).toEqual(points)
})

test('背景居中裁切后在原画布像素处调色',()=>{
  const calls:number[][] = []
  const ctx = {drawImage(_:unknown,...args:number[]){calls.push(args)},fillRect(){},
    createRadialGradient(...args:number[]){calls.push(args);return {addColorStop(){}}}}
  const canvas = {getContext:()=>ctx,toDataURL:()=>''} as unknown as HTMLCanvasElement
  shade(canvas,doc,{naturalWidth:400,naturalHeight:200} as HTMLImageElement,[point])
  expect(calls).toEqual([[-500,0,2000,1000],[120,210,0,120,210,200]])
})

test('逐层选择保留未动位置，拒绝资产、尺寸和异常值',()=>{
  const positions = {title:{x:10,y:20},detail:{x:50,y:60}}
  const changes = {title:'新展览',positions,image:'bad',logo:'bad',width:2}
  const edits = editsFor(doc,changes)
  expect(combine(doc,edits)).toEqual({title:'新展览',positions:{...doc.positions,...positions}})
  expect(combine(doc,edits.filter(e=>e.patch.positions?.title))).toEqual({positions:{logo:{x:30,y:40},title:positions.title}})
  expect(()=>editsFor(doc,{titleSize:9999})).toThrow()
  expect(()=>editsFor(doc,{positions:{title:{x:NaN,y:0}}})).toThrow()
})

test('请求不上传图片，客户端忽略取消时仍拒绝迟到响应',async()=>{
  const controller = new AbortController()
  const body = {sessionId:'s',model:{providerID:'p',modelID:'m'},instruction:'精简',notes:[],page:revisionPage(doc)}
  const pending = askRevision({async reviseDesign(workspace,request,signal){
    expect(workspace).toBe('w');expect(signal).toBe(controller.signal)
    expect(request.page).not.toHaveProperty('logo');expect(request.page).not.toHaveProperty('image')
    return {changes:{title:'迟到'}}
  }},'w',body,controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({name:'AbortError'})
})
