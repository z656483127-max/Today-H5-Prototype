import { useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useVerified } from './useVerified';
import { api, useResource } from './api';
import { RequestState, Result, Empty } from './Shared';

const labels = { ack: '认', deny: '不认', graduate: '毕业' };
const path = 'insight/candidates';

export default function Discover() {
  const model = useVerified(path);
  const hot = useResource('insight/hot');
  const bundles = useResource('insight/bundles');
  const [accepted, keep] = useState([]);
  const ask = useDialog();

  async function decide(item, decision) {
    const { candidateId } = item;
    if (decision === 'graduate' && !await ask('将这条推断确认为记忆？')) return;
    model.run(signal => api(path, 'POST', { candidateId, decision }, signal), ({ items }, r) => {
      const matched = decision === 'graduate' ? r.graduated : r.status === decision && r.candidateId === candidateId;
      if (!r.ok || !matched || items.some(c => c.candidateId === candidateId)) throw Error('候选状态未同步，请重试读取。');
      keep(old => decision === 'ack' ? [...old, item] : old.filter(c => c.candidateId !== candidateId));
      const memory = decision === 'graduate' && !r.memoryCorrected ? '，未核实记忆更新' : '';
      return ({ ack: '已认同', deny: '已标记不认', graduate: '已毕业' })[decision] + memory + ' · ' + item.text;
    });
  }

  return <section className="tm-stack" aria-label="洞察发现">
    <h3>待核对的推断</h3>
    <RequestState {...model} fallback="正在核对候选…"/>
    <Button tone="quiet" disabled={model.busy} onClick={model.retry}>刷新候选</Button>
    {model.data?.items.length === 0 && <Empty>暂无新候选。</Empty>}
    {model.data?.items.map(c => <Card key={c.candidateId}>
      <p>{c.text}</p>
      {c.evidenceExpired ? <p>依据已过期，请刷新候选。</p> : <>
        <p className="subtle">认同会写入推断记忆，毕业会将它确认为事实。</p>
        <div className="tm-actions">{Object.entries(labels).map(([action,label]) =>
          <Button key={action} tone={action === 'ack' ? 'primary' : 'quiet'}
            disabled={model.locked} onClick={() => decide(c, action)}>{label}</Button>)}</div>
      </>}
    </Card>)}
    {accepted.map(c => <Card key={c.candidateId}><p>本次认同 · {c.text}</p>
      <Button disabled={model.locked} onClick={() => decide(c, 'graduate')}>毕业</Button></Card>)}
    <h3>最近常被提到</h3>
    <Result resource={hot}>{({ items }) => items.length ? items.map(i =>
      <Card key={i.key}>{i.key} · {i.text}</Card>) : <Empty>最近七天没有热度记录。</Empty>}</Result>
    <h3>可合并建议</h3>
    <Result resource={bundles}>{({ suggestions }) => suggestions.length ? suggestions.map((s,i) =>
      <Card key={i}>{s}</Card>) : <Empty>暂无可合并的内容。</Empty>}</Result>
  </section>;
}
