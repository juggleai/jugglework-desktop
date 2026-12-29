import {expect,test} from 'bun:test'
import {fitPlan, type Plan} from '../src/react-app/domains/design/layout'
import type {Design} from '../src/react-app/domains/design/render'

const plan:Plan = {title:'产品发布会',subtitle:'欢迎参加',detail:'19:00',layout:'center',titleSize:90,accent:'#ffaa00',background:'#123456',visualPrompt:'night'}
const original:Design = {title:'原版',subtitle:'',detail:'',layout:'left',titleSize:70,accent:'#ff0000',background:'#222222',image:'background',logo:'logo',width:1024,height:1536,positions:{title:{x:30,y:30},logo:{x:45,y:60}}}

test('自动缩字适配，保持可编辑字段与素材，不存储生成提示词',()=>{
  const next = fitPlan(original,plan,d => ({boxes:{},warnings:d.titleSize > 80 ? ['超出画布'] : []}))
  expect(next.titleSize).toBe(78)
  expect(next.title).toBe(plan.title)
  expect(next.detail).toBe('19:00')
  expect(next.positions).toEqual({logo:original.positions.logo})
  expect(next.image).toBe(original.image)
  expect(next.logo).toBe(original.logo)
  expect(next).not.toHaveProperty('visualPrompt')
  expect(original.title).toBe('原版')
})
test('最小字号仍无法容纳则停止，不截断内容',()=>{
  const sizes:number[]=[]
  expect(()=>fitPlan(original,{...plan,titleSize:47},d=>{sizes.push(d.titleSize);return {boxes:{},warnings:['溢出']}})).toThrow('精简文案')
  expect(sizes).toEqual([47,42])
})
test('阻止覆盖已定位的 Logo',()=>{
  const box={x:0,y:100,width:300,height:50}
  expect(()=>fitPlan(original,plan,()=>({boxes:{logo:box,title:box},warnings:[]}))).toThrow('遮挡 Logo')
})
