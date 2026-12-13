import ExportData from './ExportData';
import { Button, Card, Select } from '@/components/tomorrow/design';
import dynamic from 'next/dynamic';
import Diagnostics from './Diagnostics';
import Personalization from './Personalization';
import Preferences from './Preferences';
import { useState } from 'react';
import { api, useResource } from './api';
import { Result } from './Shared';

function CapabilityList() {
  const resource = useResource('capabilities');
  return <Result resource={resource}>{({ items }) => <>
    <p className="subtle">仅显示当前接入状态，不会执行这些能力。</p>
    {items.length ? items.map(item => {
      const status = !item.enabled ? '未启用' : item.probe?.ok === true ? '可用' : '检查未通过';
      return <div key={item.id} className="tm-toolbar">
        <span>{item.label}{item.cost === 'per-call' && ' · 按次计费'}</span>
        <strong>{status}</strong>
      </div>;
    }) : <p>暂无能力记录。</p>}
    <Button tone="quiet" onClick={resource.reload}>重新检查</Button>
  </>}</Result>;
}

function Capabilities() {
  const [open, toggle] = useState(false);
  return <Card>
    <details onToggle={event => toggle(event.currentTarget.open)}>
      <summary>助手能力</summary>
      {open && <CapabilityList/>}
    </details>
  </Card>;
}

const Relations = dynamic(() => import("./Relations"));
export default function Mine({ settings, apply, persona, updatePersona }) {
  const [relations, showRelations] = useState(false);
  const session = useResource('authn/session');
  const guardian = useResource('guardian/status');
  const [status, update] = useState('');
  async function save(e) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    const voice = {};
    for (const key of ['asr', 'tts', 'read']) {
      if (fields[key] && (fields[key] === 'on') !== settings.data.voice?.[key]) voice[key] = fields[key] === 'on';
      delete fields[key];
    }
    if (Object.keys(voice).length) fields.voice = voice;
    update('保存中');
    try {
      apply(await api('settings', 'POST', fields));
      update('设置已保存');
    } catch (e) { update(e.message); }
  }
  return <>
    <Result resource={session}>{data => <Card><h2>{data.username || '我的账号'}</h2></Card>}</Result>
    <Button tone="quiet" aria-expanded={relations} onClick={() => showRelations(!relations)}>关系图谱</Button>
    {relations && <Relations/>}
    <ExportData/>
    <Personalization persona={persona} updatePersona={updatePersona}/>
    <Card><h2>外观设置</h2>
      <Result resource={settings}>{data => <form className="tm-stack" onSubmit={save}>
        <Select name="theme" label="主题" defaultValue={data.theme || 'system'}>
          <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
        </Select>
        <Select name="fontSize" label="字号" defaultValue={data.fontSize || 'medium'}>
          <option value="small">小号</option><option value="medium">标准</option><option value="large">大号</option>
        </Select>
        <h2>语音设置</h2>
        <p className="subtle">听写使用浏览器语音识别，音频可能由浏览器服务商在线处理。朗读仅使用本地普通话语音。开启语音合成后，可手动朗读或设置自动朗读。设置与经典版同步。</p>
        {Object.entries({ asr: '语音输入', tts: '语音合成', read: '自动朗读' }).map(([key, label]) =>
          <Select key={key} label={label} name={key} defaultValue={data.voice?.[key] == null ? '' : data.voice[key] ? 'on' : 'off'}>
              {data.voice?.[key] == null && <option value="">未设置（工作台默认关闭）</option>}
              <option value="on">开启</option><option value="off">关闭</option>
            </Select>)}
        <Button type="submit" disabled={status === '保存中'}>保存设置</Button>
      </form>}</Result>
      <p role="status">{status}</p>
    </Card>
    <Preferences/>
    <Capabilities/>
    <Diagnostics/>
    <Result resource={guardian}>{data => <Card><h2>守护状态</h2>
      <p>{data.running ? '运行中' : '未运行'}</p><p>{data.scope.join('、')}</p></Card>}</Result>
    <div className="tm-actions"><a href="/tomorrow.html?tab=today">TCK 与夜间流程</a>
      <a href="/tomorrow.html?tab=mine">经典版设置</a><a href="/manage.html">管理台</a></div>
  </>;
}
