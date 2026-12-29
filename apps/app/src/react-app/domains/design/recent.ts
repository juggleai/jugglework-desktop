type Summary={id:string;updatedAt:number}
export type LastPage={id:string;index:number}
export function recentDesign(items:Summary[],last?:LastPage|null):LastPage|undefined {
  if(last&&items.some(item=>item.id===last.id))return last
  const newest=items.reduce<Summary|undefined>((a,b)=>!a||b.updatedAt>a.updatedAt?b:a,undefined)
  return newest?{id:newest.id,index:0}:undefined
}
export function lastPage(key:string):LastPage|undefined{
  try{
    const value=JSON.parse(localStorage.getItem(key)??'null')
    if(typeof value?.id==='string'&&Number.isInteger(value.index)&&value.index>=0&&value.index<100)return value
  }catch{/* Storage may be disabled. */}
}
