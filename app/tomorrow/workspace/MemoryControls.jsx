import { useState } from 'react';
import { Button, Card, Input } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api } from './api';
import { Empty, RequestState } from './Shared';
import { useVerified } from './useVerified';

function Rules({ taboo = false, sync }) {
  const path = taboo ? 'taboos' : 'suppression';
  const title = taboo ? '禁忌' : '别再提';
  const model = useVerified(path);
  const rows = taboo ? model.data : model.data?.rules.filter(r => r.active);
  const [text, edit] = useState('');
  const ask = useDialog();
  function add(e) {
    e.preventDefault();
    const topic = text.trim();
    if (!topic || rows?.some(r => (r.text || r.topic) === topic)) return;
    const body = taboo ? { text: topic } : { scope: 'theme', topic, reason: '用户选择别再提' };
    model.run(signal => api(path, 'POST', body, signal), (data, receipt) => {
      if (!(taboo ? data.some(r => r.text === topic || r.id === receipt.item.id) :
        data.rules.some(r => r.id === receipt.rule.id && r.active))) throw Error('未读到新增的规则。');
      edit('');
      sync();
      return '已添加 · ' + topic;
    });
  }
  async function restore(row) {
    if (!await ask('恢复「' + (row.text || row.topic || row.taskId || '全局') + '」的提醒？')) return;
    model.run(signal => api(path + '?id=' + encodeURIComponent(row.id), 'DELETE', undefined, signal), data => {
      if (taboo ? data.some(r => r.id === row.id) : !data.rules.some(r => r.id === row.id && !r.active)) {
        throw Error('未读到恢复结果。');
      }
      sync();
      return '已撤回这条规则，同主题的其他规则可能仍然生效。';
    });
  }
  const exists = rows?.some(r => (r.text || r.topic) === text.trim());
  return <section aria-label={title} className="tm-stack">
    <h3>{title}</h3>
    <RequestState {...model} fallback={'正在核对' + title + '…'}/>
    {rows && <>
      <form className="tm-stack" onSubmit={add}>
        <Input label={title + '主题'} value={text} maxLength={120} disabled={model.locked}
          error={exists ? '已有相同主题' : ''} onChange={e => edit(e.target.value)}/>
        <Button disabled={model.locked || !text.trim() || exists} type="submit">添加{title}</Button>
      </form>
      {!rows.length && <Empty>暂无{title}规则。</Empty>}
      {rows.map(row => <Card key={row.id}>
        <strong>{row.text || row.topic || row.taskId || '全局'}</strong>
        <p>{row.source || row.reason}</p>
        {row.expiresAt && <p>截止 {new Date(row.expiresAt).toLocaleString('zh-CN')}</p>}
        <Button disabled={model.locked || row.revocable === false} tone="quiet"
          onClick={() => restore(row)}>恢复提醒</Button>
      </Card>)}
    </>}
  </section>;
}

function Extract({ refresh }) {
  const model = useVerified('extract?limit=100');
  const ask = useDialog();
  async function decide(row, decision) {
    if (decision === 'ack' && !await ask('确认将「' + row.text + '」保存为记忆？')) return;
    model.run(signal => api('extract', 'PATCH', { batch: [{ id: row.id, decision, at: row.at }] }, signal),
      async ({ items }, receipt) => {
        const r = receipt.results?.find(i => i.id === row.id);
        if (!r?.ok || r.status !== 'done') throw Error(r?.error || '候选已变更，请重新读取。');
        if (items.some(i => i.id === row.id)) throw Error('候选尚未移出。');
        if (decision === 'reject') return '已忽略，未写入记忆。';
        refresh();
        const data = await api(r.saved === 'taboo' ? 'taboos' : 'memory?scope=global');
        const list = r.saved === 'taboo' ? data : data.items;
        if (!list.some(i => i.text.trim() === row.text.trim())) throw Error('未读到对应内容，请刷新核对。');
        return r.saved === 'taboo' ? '已转入禁忌。' : '已在记忆列表中核实。';
      });
  }
  return <section className="tm-stack" aria-label="待确认抽取">
    <h3>待确认抽取</h3>
    <RequestState {...model} fallback="正在核对候选…"/>
    {model.data?.items.length === 0 && <Empty>没有待确认的记忆。</Empty>}
    {model.data?.items.map(row => <Card key={row.id}>
      <p>{row.text}</p>
      <div className="tm-actions">
        <Button disabled={model.locked} onClick={() => decide(row, 'ack')}>确认进记忆</Button>
        <Button disabled={model.locked} tone="quiet" onClick={() => decide(row, 'reject')}>忽略</Button>
      </div>
    </Card>)}
  </section>;
}

export default function MemoryControls({ reload, refreshPreview }) {
  const [taboos, refreshTaboos] = useState(0);
  const [rules, refreshRules] = useState(0);
  return <div className="tm-stack">
    <Extract refresh={() => { reload(); refreshRules(n => n + 1); refreshTaboos(n => n + 1); }}/>
    <p className="subtle">禁忌和「别再提」共用主题规则，可能同时显示。恢复提醒不会删除记忆。</p>
    <Rules taboo key={'taboo' + taboos} sync={() => { refreshRules(n => n + 1); refreshPreview(); }}/>
    <Rules key={'rule' + rules} sync={() => { refreshTaboos(n => n + 1); refreshPreview(); }}/>
  </div>;
}
