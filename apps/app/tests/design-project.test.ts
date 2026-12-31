import {expect,test} from 'bun:test'
import {pack,unpack} from '../src/react-app/domains/design/project'
import type {Design} from '../src/react-app/domains/design/render'
const page:Design={title:'发布会',subtitle:'',detail:'',layout:'left',width:1024,height:1536,background:'#123456',accent:'#ffffff',titleSize:90,image:'photo',logo:'logo',positions:{}}
test('旧单页稿与多页项目互通，排序后引用仍指向原图',()=>{
  expect(unpack(page).pages).toEqual([page])
  const pages=[page,{...page,image:'other'},{...page,image:'other'}]
  const project=pack({pages,index:2,brandName:'品牌'})
  expect(project.extraPages?.[1]).toMatchObject({logo:'@0',image:'@1'})
  const restored=unpack(project)
  expect(restored.pages).toEqual(pages)
  expect(restored.brandName).toBe('品牌')
  const reordered=pages.slice().reverse()
  expect(unpack(pack({pages:reordered,index:0})).pages).toEqual(reordered)
})
test('满 100 页的批次可保存，超限拒绝',()=>{
  const pages=Array.from({length:100},()=>page)
  expect(unpack(pack({pages,index:0})).pages).toHaveLength(100)
  expect(()=>pack({pages:[page,...pages],index:0})).toThrow()
})
