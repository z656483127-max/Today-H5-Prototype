'use client';
import {useEffect,useState} from 'react';
export default function DraftTimeEditor({item,index,version,disabled,onSave}) {
  const [value,setValue]=useState(item.when||'');
  useEffect(()=>setValue(item.when||''),[version,item.when]);
  return <div className="small" style={{margin:'6px 0'}}><label>第{index+1}项时间<input aria-label={'第'+(index+1)+'项时间'} value={value} maxLength={120} disabled={disabled} onChange={e=>setValue(e.target.value)} placeholder="例如：明天下午14:00"/></label><button className="pill" disabled={disabled||!value.trim()||value===item.when} onClick={()=>onSave(index,value,crypto.randomUUID())}>保存时间并更新草案</button></div>;
}
