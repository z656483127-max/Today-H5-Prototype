import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { Button, Card, Input, Modal, Toast } from '@/components/tomorrow/design';
import { Result } from './Shared';
import { api, useResource } from './api';

const fields = {
  userName: '怎么称呼我', identity: '身份', focus: '优先关注',
  rhythm: '作息节律', energy: '精力', focusTime: '专注时间',
  lifeScene: '常见场合', stage: '当前阶段', cogneed: '认知需求',
};
const defaults = { name: '', style: '默认', avatarState: '静默' };

export default function Personalization({ persona, updatePersona }) {
  const [panel, show] = useState('');
  const [notice, notify] = useState('');
  function saved(result) {
    if (panel === 'persona') updatePersona(result.persona);
    notify(panel === 'persona' ? '已保存助手人设' : '已保存个人资料');
    show('');
  }
  return <Card>
    <h2>个性化</h2>
    <Result resource={persona}>{({ persona: current }) => <>
      <p>{current?.name || 'Tomorrow'} · {current?.style || '默认'} · {current?.avatarState || '静默'}</p>
      <Button tone="quiet" onClick={() => show('persona')}>编辑助手人设</Button>
      {panel === 'persona' && <Editor assistant data={current} close={() => show('')} saved={saved}/>}
    </>}</Result>
    <Button tone="quiet" onClick={() => show('profile')}>编辑个人资料</Button>
    {panel === 'profile' && <Profile close={() => show('')} saved={saved}/>}
    <Toast message={notice} onDismiss={notify}/>
  </Card>;
}

function Profile(props) {
  const resource = useResource('profile');
  return <Result resource={resource}>{data => <Editor data={data} {...props}/>}</Result>;
}

function Editor({ assistant, data, close, saved }) {
  const ask = useDialog();
  const initial = Object.fromEntries(Object.keys(assistant ? defaults : fields)
    .map(key => [key, typeof data?.[key] === 'string' ? data[key] : defaults[key] || '']));
  const [values, set] = useState(initial);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const patch = {};
  for (const [key, value] of Object.entries(values)) {
    if (value.trim() !== initial[key]) patch[key] = value.trim();
  }
  const disabled = busy || !Object.keys(patch).length || (assistant && !values.name.trim());
  function bind(key) {
    return { value: values[key], onChange: e => set({ ...values, [key]: e.target.value }) };
  }
  async function submit(event) {
    event.preventDefault();
    if (disabled) return;
    if (patch.name && !await ask('确认将助手命名为「' + patch.name + '」？')) return;
    lock(true);
    fail('');
    try {
      const result = await api(assistant ? 'persona' : 'profile', 'POST', patch);
      const stored = assistant ? result.persona : result;
      if (!stored || Object.entries(patch).some(([key, value]) => (stored[key] ?? '') !== value)) {
        throw Error('保存结果与输入不一致，请关闭后重新核对。');
      }
      saved(result);
    } catch (err) { fail(err.message); lock(false); }
  }
  return <Modal title={assistant ? '助手人设' : '个人资料'} onClose={() => !busy && close()}>
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="tm-stack">
        {assistant ? <>
          <Input label="助手名字" placeholder="首次保存请填写名字" required maxLength={20} {...bind('name')}/>
          <label className="tm-field">交流风格<select {...bind('style')}>
            {['默认','温和','直接','幽默'].map(v => <option key={v}>{v}</option>)}
          </select></label>
          <label className="tm-field">形象状态<select {...bind('avatarState')}>
            {['静默','倾听','思考','回应','欣喜'].map(v => <option key={v}>{v}</option>)}
          </select></label>
        </> : <>
          <p className="subtle">各项均可选填，每项最多 50 字。清空后保存可移除自填内容。</p>
          {Object.entries(fields).map(([key, label]) =>
            <Input key={key} label={label} maxLength={50} {...bind(key)}/>)}
        </>}
        {error && <p role="alert">{error}</p>}
        <Button type="submit" disabled={disabled}>{busy ? '保存中…' : '保存修改'}</Button>
      </fieldset>
    </form>
  </Modal>;
}
