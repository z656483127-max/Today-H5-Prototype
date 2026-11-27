'use client';
import {useEffect,useState} from 'react';

// 判断该事项是否需要「非时间补充」（缺对象/联系方式/指代不明）
function needsNote(item){
  const what=item?.what||'';
  return /联系|供应商|客户|王总|张总|李总|对方|报价|发给|交给|转交|那个|这个|他|她|它|哪|某/.test(what);
}

export default function DraftTimeEditor({item,index,version,disabled,onSave,onSaveNote}) {
  const [value,setValue]=useState(item.when||'');
  const [note,setNote]=useState('');
  useEffect(()=>{setValue(item.when||'');setNote('');},[version,item.when]);
  const showNote=needsNote(item)&&typeof onSaveNote==='function';
  return (
    <div className="small" style={{margin:'6px 0'}}>
      <label>第{index+1}项时间
        <input aria-label={'第'+(index+1)+'项时间'} value={value} maxLength={120} disabled={disabled} onChange={e=>setValue(e.target.value)} placeholder="例如：明天下午14:00"/>
      </label>
      <button className="pill" disabled={disabled||!value.trim()||value===item.when} onClick={()=>onSave(index,value,crypto.randomUUID())}>保存时间并更新草案</button>
      {showNote && (
        <div style={{marginTop:4}}>
          <label>第{index+1}项补充（对象/联系方式/具体指代）
            <input aria-label={'第'+(index+1)+'项补充'} value={note} maxLength={200} disabled={disabled} onChange={e=>setNote(e.target.value)} placeholder="例如：营销方案 / 13800001234 / 张总"/>
          </label>
          <button className="pill" disabled={disabled||!note.trim()} onClick={()=>onSaveNote(index,note,crypto.randomUUID())}>保存补充并更新草案</button>
        </div>
      )}
    </div>
  );
}
