// U9 只读汇总任务成功回执和当前账号登记的产物，不创建记忆。
'use client';
import { memoryAboutMe } from '@/lib/tomorrowClient';
import { useEffect, useState } from 'react';

const KIND_LABEL = { task_done: '任务完成', file_created: '文件生成', reminder_delivered: '提醒送达' };

export default function AgentDoings() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await memoryAboutMe();
        if (!alive) return;
        if (!r.ok) throw new Error(r.message || ('读取失败（HTTP ' + r.status + '）'));
        setItems(r.items || []);
      } catch (e) {
        if (!alive) return;
        setError(e.message || '读取失败');
        setItems([]);
      }
    })();
    return () => { alive = false; };
  }, []);

  return (
    <section className="batch" aria-label="关于我自己">
      <div className="batch-title">【关于我自己】它替你办成的事</div>
      <p className="small">这里汇总有成功回执的任务和已登记的文件，不含未经确认的提醒送达。</p>
      {error ? <p role="alert" className="small">{error}</p> : null}
      {items === null ? <p className="small">正在读取…</p> : null}
      {items && items.length === 0 ? <p className="small">近期没有匹配的成功回执或文件登记。</p> : null}
      {items && items.length > 0 ? (
        <div className="list-wrap">
          {items.map((it) => (
            <div className="row-item" key={it.factId}>
              <div className="row-main">
                <div className="row-title">{it.text}</div>
                <div className="small">
                  {KIND_LABEL[it.kind] || it.kind}
                  {it.at ? ' · ' + new Date(it.at).toLocaleString('zh-CN') : ''}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
