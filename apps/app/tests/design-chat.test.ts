import {test,expect} from 'bun:test'
import {designContext} from '../src/react-app/domains/design/chat-context'
import {designResult} from '../src/react-app/domains/design/turn-result'

test('上下文只含当前页版式及文案，不传素材或自动选择写入动作',()=>{
  const id=crypto.randomUUID()
  const context=designContext({id,index:2,revision:7,page:{title:'春日',detail:'灵感和效率',subtitle:'',titleSize:90,positions:{},layout:'left',width:1024,height:1536,accent:'#111111',background:'#222222',image:'private-image',logo:'private-logo'}})
  const binding=JSON.parse(context.split('\n')[1]!)
  expect(binding).toMatchObject({id,index:2,revision:7})
  expect(binding.newId).not.toBe(id)
  expect(context).not.toContain('private-')
  expect(context).toContain('灵感和效率')
  expect(context).toContain('不调用设计工具')
})
test('仅有建议回复时无设计写入回执',()=>{
  expect(designResult([{id:'answer',role:'assistant',parts:[{type:'text',text:'可以考虑蓝色。'}]}],'turn')).toBeUndefined()
})
