import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { Button, Card, Input } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Result, Empty } from './Shared';

const depths = { core: '核心', peripheral: '周边', stranger: '陌生' };
const kinds = { fact: '事实', intent: '意图', dynamic: '动态' };
const sources = { model: '模型提取', rule: '规则提取', manual: '手动添加' };

function Choice({ name, label, values }) {
  return <label className="tm-field">{label}<select name={name}>
    {Object.entries(values).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
  </select></label>;
}

export default function Relations() {
  const ask = useDialog();
  const resource = useResource('relations');
  const [busy, lock] = useState(false);
  const [message, tell] = useState('');
  async function write(method, body) {
    if (busy || (method === 'DELETE' && !await ask('删除与「' + body.to + '」的这条关系及关联记录？', { danger: true }))) return;
    lock(true);
    tell('');
    try {
      await api('relations', method, body);
      tell(method === 'DELETE' ? '关系已删除' : '关系已保存');
      resource.reload();
    } catch (e) { tell(e.message); }
    finally { lock(false); }
  }
  return <section className="tm-stack" aria-label="关系图谱">
    <p role="status">{message}</p>
    <Result resource={resource}>{({ groups, muse = [] }) => {
      const meta = new Map(muse.map(m => [m.id, m]));
      return <>
        <Card><form className="tm-stack" onSubmit={e => {
          e.preventDefault();
          const body = Object.fromEntries(new FormData(e.currentTarget));
          write('POST', { ...body, from: '我', to: body.to.trim(), label: body.label.trim() });
        }}>
          <Input label="对方姓名" name="to" required pattern={".*\\S.*"} maxLength={200}/>
          <Input label="关系叫法" name="label" maxLength={20}/>
          <Choice name="depth" label="关系层级" values={depths}/>
          <Choice name="kind" label="关系类型" values={kinds}/>
          <p className="subtle">同一层级和类型的关系再次保存会增加证据强度。别名由系统合并。</p>
          <Button type="submit" disabled={busy}>添加关系</Button>
        </form></Card>
        {!Object.values(groups).flat().length && <Empty>暂无关系。</Empty>}
        {Object.entries(depths).map(([depth, title]) => <section key={depth} className="tm-stack">
          <h3>{title} · {groups[depth]?.length || 0}</h3>
          {groups[depth]?.map(({ id, from, to, kind, label, strength, origin }) => {
            const info = meta.get(id);
            const key = { from, to, kind, depth };
            return <Card key={id}>
              <strong>{to} {label} {info?.statusText}</strong>
              <p>{kinds[kind]} · {sources[info?.source || origin] || '来源未知'} · 强度 {strength}</p>
              {!!info?.aliases?.length && <p>别名 · {info.aliases.join('、')}</p>}
              {!info?.former && <form className="tm-stack" onSubmit={e => {
                e.preventDefault();
                const next = new FormData(e.currentTarget).get('label').trim();
                if (next && next !== label) write('POST', { ...key, label: next });
              }}>
                <Input label="修改叫法" name="label" defaultValue={label || ''} maxLength={20} required/>
                <Button type="submit" disabled={busy}>保存叫法并增加一次证据</Button>
              </form>}
              <Button tone="quiet" disabled={busy} onClick={() => write('DELETE', key)}>删除关系</Button>
            </Card>;
          })}
        </section>)}
      </>;
    }}</Result>
  </section>;
}
