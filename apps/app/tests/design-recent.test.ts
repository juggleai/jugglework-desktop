import {expect,test} from 'bun:test'
import {recentDesign} from '../src/react-app/domains/design/recent'

test('续改与预览优先使用本会话上次编辑的页面，而非列表第一项',()=>{
  const items=[{id:'b',updatedAt:20},{id:'a',updatedAt:10}]
  expect(recentDesign(items,{id:'a',index:2})).toEqual({id:'a',index:2})
  expect(recentDesign(items.slice().reverse())).toEqual({id:'b',index:0})
  expect(recentDesign(items,{id:'different-session',index:1})).toEqual({id:'b',index:0})
  expect(recentDesign([])).toBeUndefined()
})
