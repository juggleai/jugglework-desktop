/** @jsxImportSource react */
import {useState} from 'react';
import type {MotionImageLayer as Layer} from '../../../../app/lib/jugglework-server';

const labels = {image:'图片',logo:'Logo',watermark:'水印'};
const presets = {
  image:{x:.5,y:.5,width:.4,opacity:1,aboveText:false},
  logo:{x:.85,y:.16,width:.18,opacity:1,aboveText:true},
  watermark:{x:.8,y:.82,width:.25,opacity:.35,aboveText:true},
};

export function MotionImageInspector({images,assets,update,upload,disabled}:{
  images:Layer[];assets:string[];update:(images:Layer[])=>void;upload?:(file:File)=>Promise<string>;disabled:boolean;
}) {
  const [kind,setKind]=useState<Layer['kind']>('image');
  const [error,setError]=useState('');
  const paths=assets.filter(path=>/\.(png|jpe?g)$/i.test(path));
  function add(path:string) {
    if (!path || images.length>=8) return;
    update([...images,{...presets[kind],kind,id:crypto.randomUUID(),path}]);
  }
  const ordered = [...images].sort((a,b)=>Number(a.aboveText)-Number(b.aboveText));
  function move(index:number,delta:number) {
    const next=ordered.slice();
    const other=next[index+delta];
    if (!other) return;
    const layer=next.splice(index,1)[0]!;
    next.splice(index+delta,0,{...layer,aboveText:other.aboveText});
    update(next);
  }
  return <fieldset disabled={disabled} className="grid w-full min-w-0 gap-2 border-t py-2">
    <legend className="font-medium">图片图层 · {images.length}/8</legend>
    <fieldset disabled={images.length>=8} className="flex min-w-0 flex-wrap items-center gap-2">
      <select aria-label="图片用途" className="rounded border bg-transparent p-1" value={kind} onChange={e=>setKind(e.currentTarget.value as Layer['kind'])}>
        <option value="image">图片</option><option value="logo">Logo</option><option value="watermark">水印</option>
      </select>
      <select aria-label="添加已有图片" value="" className="min-w-0 flex-1 rounded border bg-transparent p-1" onChange={e=>add(e.currentTarget.value)}>
        <option value="">从素材添加</option>{paths.map(path=><option key={path} value={path}>{path.slice(7)}</option>)}
      </select>
      {upload && <label className="cursor-pointer rounded border px-2 py-1">导入{labels[kind]}
        <input type="file" accept=".jpg,.jpeg,.png" className="sr-only" onChange={async e=>{
          const file=e.currentTarget.files?.[0]; e.currentTarget.value='';
          if (!file) return;
          setError('');
          try {add(await upload(file));} catch (err) {setError(err instanceof Error?err.message:'导入失败');}
        }}/>
      </label>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {ordered.map((layer,index)=>{
      const patch=(values:Partial<Layer>)=>update(ordered.map(item=>item.id===layer.id?{...item,...values}:item));
      return <div key={layer.id} className="grid gap-1 rounded-lg border p-2 text-xs">
        <div className="flex items-center gap-2">
          <strong className="mr-auto truncate" title={layer.path}>{labels[layer.kind]} {index+1} · {layer.path.slice(7)}</strong>
          <button type="button" disabled={!index} onClick={()=>move(index,-1)}>下移</button>
          <button type="button" disabled={index===ordered.length-1} onClick={()=>move(index,1)}>上移</button>
          <button type="button" onClick={()=>update(ordered.filter(item=>item.id!==layer.id))}>移除</button>
        </div>
        {(['width','opacity'] as const).map(key=><label key={key} className="flex items-center gap-2">
          {key==='width'?'宽度':'不透明度'}<input className="min-w-0 flex-1" type="range" min={key==='width'?2:0} max={100} value={Math.round(layer[key]*100)} onChange={e=>patch({[key]:e.currentTarget.valueAsNumber/100})}/>{Math.round(layer[key]*100)}%
        </label>)}
        <div className="flex justify-between"><label><input type="checkbox" checked={layer.aboveText} onChange={e=>patch({aboveText:e.currentTarget.checked})}/> 置于文字上方</label>
          <button type="button" onClick={()=>patch({x:.5,y:.5})}>居中</button></div>
      </div>;
    })}
  </fieldset>;
}
