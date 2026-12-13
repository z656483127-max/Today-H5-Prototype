import MenuButton from './MenuButton';
import Avatar, { colors, useAppearance, changeAppearance } from './Avatar';
import MineReview from './MineReview';
import './personal-classic.css';
import ExportData from './ExportData';
import { Button, Card, Select, Modal, Toast } from '@/components/tomorrow/design';
import dynamic from 'next/dynamic';
import Diagnostics from './Diagnostics';
import Personalization, { Profile } from './Personalization';
import Preferences from './Preferences';
import { useEffect, useState } from 'react';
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
function Row({ href, children, ...props }) {
  const Component = href ? 'a' : 'button';
  return <Component href={href} className="pc-row" {...props}>{children}
    <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
  </Component>;
}

const modes = {system:'跟随系统', light:'浅色', dark:'深色'};

function Appearance({ close, name, mode, setMode, status }) {
  const { size, color } = useAppearance();
  return <Modal title="形象与外观" onClose={close} busy={status === '保存中'}>
    <div className="pc-preview">
      <Avatar/>
      <b>{name}</b><p>在场 · 你不在，我也替你看着</p>
      <div className="pc-card"><Avatar size={46.4}/><b>{name}</b>
        <p>帮我记一下明天的会。</p><p>好，已经记下了。</p><p>谢谢。</p>
      </div>
    </div>
    <h3>聊天主题</h3>
    <div className="pc-card pc-colors" role="group" aria-label="聊天主题颜色">
      {colors.map((label, index) => <button key={label} data-chat-accent={index}
        aria-label={label} aria-pressed={color === index} onClick={() => changeAppearance({ color: index })}/>)}
    </div>
    <h3>虚拟形象大小</h3>
    <div className="pc-card">
      <div className="pc-toggle">{[60,80,100].map((value,index) =>
        <button className="pc-btn" key={value} aria-pressed={size === value}
          onClick={() => changeAppearance({ size: value })}>{['小','中','大'][index]}</button>)}</div>
      <div className="pc-line"><input type="range" min="56" max="112" step="2" value={size} aria-label="拖动调节形象大小"
        onChange={e => changeAppearance({ size: Number(e.target.value) })}/>{size}</div>
      <p className="subtle">形象大小和聊天颜色在本次打开工作台期间生效。</p>
    </div>
    <h3>模式</h3>
    <div className="pc-card">
      {Object.entries(modes).map(([key,label]) => <button key={key} className="pc-row"
        disabled={status === '保存中'} aria-pressed={mode === key} onClick={() => setMode(key)}>
        {label}{mode === key && <span aria-hidden="true">✓</span>}</button>)}
      <p role="status">{status}</p>
    </div>
  </Modal>;
}

export default function Mine({ settings, apply, persona, updatePersona, assistantName, openMenu, tool, onHandled, go }) {
  const [panel, show] = useState('');
  const [more, toggle] = useState(false);
  const [systemDark, setDark] = useState(false);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const change = () => setDark(media.matches);
    change();
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    if (tool) {
      show(tool);
      onHandled();
    }
  }, [tool, onHandled]);
  const mode = settings.data?.theme || 'system';
  const dark = mode === 'dark' || (mode === 'system' && systemDark);
  const session = useResource('authn/session');
  const guardian = useResource('guardian/status');
  const [status, update] = useState('');
  const [notice, notify] = useState('');
  async function setMode(theme) {
    if (theme === mode || status === '保存中') return;
    update('保存中');
    try {
      const result = await api('settings', 'POST', { theme });
      if (result.theme !== theme) throw Error('主题未保存，请重试。');
      apply(result);
      update('主题已保存');
    } catch (e) { update(e.message); notify(e.message); }
  }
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
  return <div className="pc-page">
    <header className="pc-profile">
      <MenuButton openMenu={openMenu}/>
      <button className="pc-photo" aria-label={assistantName + ' 的形象，点一下进入形象页调大小'} onClick={() => show('appearance')}><Avatar/></button>
      <button className="pc-mode" disabled={!settings.data || status === '保存中'}
        aria-label={dark ? '切换到浅色模式' : '切换到深色模式'} onClick={() => setMode(dark ? 'light' : 'dark')}>
        <svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          {dark ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></>
            : <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>}
        </svg>
      </button>
    </header>
    <MineReview/>
    <section className="pc-card pc-list">
      <Row onClick={() => show('appearance')}>形象与外观</Row>
      <Row onClick={() => show('profile')}>我的资料</Row>
      <Row href="/collect-sources.html" target="_blank" rel="noopener">数据源与采集</Row>
      <Row href="/health-mock.html" target="_blank" rel="noopener">健康</Row>
      <Row href="/tomorrow.html?tab=mine">经典版设置</Row>
      <Row onClick={() => toggle(!more)} aria-expanded={more}>更多设置</Row>
      {more && <>
        <Row onClick={() => go('today')}>今天压下的</Row>
        <Row href="/tomorrow.html?tab=today">TCK 与夜间流程</Row>
        <Row href="/manage.html">管理台</Row>
      </>}
      <Row onClick={() => show('relations')}>关系图谱</Row>
    </section>
    {panel === 'relations' && <Modal title="关系图谱" onClose={() => show('')}><Relations/></Modal>}
    {panel === 'appearance' && <Appearance name={assistantName} close={() => show('')} mode={mode} setMode={setMode} status={status}/>}
    {panel === 'profile' && <Profile close={() => show('')} saved={() => { show(''); notify('资料已保存'); }}/>}
    <Result resource={session}>{data => <Card><h2>{data.username || '我的账号'}</h2></Card>}</Result>
    <ExportData/>
    <Personalization persona={persona} updatePersona={updatePersona}/>
    <Card><h2>外观设置</h2>
      <Result resource={settings}>{data => <form key={mode} className="tm-stack" onSubmit={save}>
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
    <Toast message={notice} onDismiss={notify}/>
  </div>;
}
