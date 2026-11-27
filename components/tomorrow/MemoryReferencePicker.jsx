'use client';
import {useEffect,useState} from 'react';
import {factsList} from '@/lib/tomorrowClient';

export default function MemoryReferencePicker({value,onChange,disabled}) {
  const [open,setOpen]=useState(false),[items,setItems]=useState(null),[error,setError]=useState('');
  async function load() {
    setError(''); setItems(null); onChange([]);
    try {const r=await factsList();if(!r.ok)throw Error(r.message||'参考记忆读取失败');setItems(r.items||[]);}
    catch(e){setError(e.message);}
  }
  useEffect(()=>{const refresh=()=>{onChange([]);setItems(null);setOpen(false);};window.addEventListener('tomorrow:memory-updated',refresh);return()=>window.removeEventListener('tomorrow:memory-updated',refresh);},[onChange]);
  return <div className="small" style={{padding:'8px 12px'}}>
    <button className="pill" disabled={disabled} onClick={()=>{if(!open)load();setOpen(!open);}}>参考记忆（已选 {value.length}/5）</button>
    {open&&<div><p>仅参考你选中的声明；不会据此自动新增待办或补全时间。</p>
      {items===null&&!error&&<p>正在读取…</p>}
      {error&&<p role="alert">{error}<button disabled={disabled} onClick={load}>重试</button></p>}
      {items?.length===0&&<p>还没有全局事实记忆，可在记忆页记录。</p>}
      {items?.map(f=><label key={f.factId} style={{display:'block'}}><input type="checkbox" disabled={disabled||(!value.some(r=>r.factId===f.factId)&&value.length>=5)} checked={value.some(r=>r.factId===f.factId)} onChange={e=>onChange(e.target.checked?[...value,{factId:f.factId,version:f.version}]:value.filter(r=>r.factId!==f.factId))}/>{f.text}（用户声明 · v{f.version}）</label>)}
      <button className="pill" disabled={disabled} onClick={load}>刷新记忆并清空选择</button>
    </div>}
  </div>;
}
