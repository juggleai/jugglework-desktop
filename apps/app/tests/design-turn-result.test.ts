import {test,expect} from 'bun:test'
import type {UIMessage} from 'ai'
import {designResult} from '../src/react-app/domains/design/turn-result'

function turn(turnId:string,id:string,state='output-available'):UIMessage{
  return {id:turnId+'-reply',role:'assistant',parts:[{type:'dynamic-tool',toolName:'jugglework_design_apply',toolCallId:'call',state,input:{},output:JSON.stringify({turnId,sessionId:'session',index:1,summary:{id}})}]} as UIMessage
}
test('连续两轮的设计产物仅关联各自的原始消息',()=>{
  const a=crypto.randomUUID(),b=crypto.randomUUID()
  const messages=[turn('first',a),turn('second',b)]
  expect(designResult(messages,'first')).toEqual({id:a,index:1,session:'session'})
  expect(designResult(messages,'second')?.id).toBe(b)
  expect(designResult(messages,'third')).toBeUndefined()
})
test('失败、普通文件工具与无效输出不展示设计稿',()=>{
  const id=crypto.randomUUID()
  const m=turn('first',id)
  expect(designResult([turn('first',id,'output-error')],'first')).toBeUndefined()
  expect(designResult([turn('first','invalid')],'first')).toBeUndefined()
  expect(designResult([JSON.parse(JSON.stringify(m).replace('jugglework_design_apply','write'))],'first')).toBeUndefined()
})
