import { useEffect, useRef, useState } from 'react';
import { Search, Sun, Activity, Eye, Users, Layers, ListChecks, Bookmark, Lightbulb, Folder,
  CircleUserRound, Palette, Shield, SquarePen, Settings, Plus, X, Files, Calendar, Clock, History } from 'lucide-react';
import Avatar from './Avatar';

function Drawer({ close, children }) {
  const ref = useRef(null);
  const touch = useRef(null);
  useEffect(() => {
    const node = ref.current;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog className="tm-drawer" ref={ref} aria-label="菜单" onCancel={close}
    onClick={e => { if (e.target === ref.current && e.clientX >= ref.current.offsetWidth) close(); }}
    onTouchStart={e => { touch.current = e.touches[0]; }}
    onTouchEnd={e => {
      const delta = touch.current;
      if (delta && delta.clientX - e.changedTouches[0].clientX > 70 &&
        Math.abs(delta.clientY - e.changedTouches[0].clientY) < 45) close();
    }}>{children}</dialog>;
}

function Conversations({ threads: { active, items, preview }, chatCommand, current }) {
  const [filter, find] = useState('');
  const query = filter.trim().toLowerCase();
  const main = { id:'main', title:'主对话', preview };
  const matches = t => [t.title,t.preview].some(value => value?.toLowerCase().includes(query));
  const side = items.filter(t => t.id !== 'main' && matches(t));
  const item = t => <button key={t.id} className="tm-conversation" aria-current={current === 'chat' && t.id === active ? 'page' : undefined}
    onClick={() => chatCommand(t.id === 'main' ? 'main' : 'side', t.id)}>
    <b>{t.title || '旁聊'}</b>{t.preview && <span>{t.preview}</span>}
  </button>;
  return <>
    <p className="tm-section-label">对话</p>
    <label className="tm-find"><Search size={16}/><input aria-label="搜索对话" type="search" value={filter}
      onChange={e => find(e.target.value)} placeholder="搜索对话"/></label>
    {matches(main) && item(main)}
    <div className="tm-side-row"><p className="tm-section-label">旁聊</p>
      <button className="tm-circle" aria-label="新建旁聊" onClick={() => chatCommand('side')}><Plus size={18}/></button>
    </div>
    {side.map(item)}
    {!side.length && <p className="tm-conversation-note">{query ? '没有匹配的旁聊。' : '还没有旁聊。点＋开一个，专门聊一件事，和主对话分开记。'}</p>}
  </>;
}

export default function Navigation({ desktop, current, threads, assistantName, go, chatCommand, legacy, close }) {
  const link = (Icon, text, id, tool) => <button className="tm-navigate" onClick={() => go(id, tool)}
    aria-current={id === current && !tool ? 'page' : undefined}><Icon/>{text}</button>;
  const search = link(Search,'搜索','search');
  const today = link(Sun,'明天','today');
  const tasks = link(ListChecks,'任务','tasks');
  const memory = link(Bookmark,'记忆','memory');
  const mine = link(CircleUserRound,'我的','mine');
  const discover = <>
    {link(Activity,'动态','activity')}
    {link(Eye,'照见','today','insight')}
    {link(Users,'关系','mine','relations')}
    {link(Layers,'全景','system')}
  </>;
  const resources = <>
    {link(Lightbulb,'点子','ideas')}
    {link(Folder,'资源库','library')}
  </>;
  const personal = <>
    {link(Palette,'形象与外观','mine','appearance')}
    {link(Shield,'云端守护 · 24 小时','guardian')}
  </>;
  const extensions = <>
    {link(Files,'文档','documents')}
    {link(Clock,'后台任务','tasks','agent')}
    {link(Calendar,'整理计划','tasks','plan')}
    <button className="tm-navigate" onClick={() => chatCommand('history')}><History/>历史消息</button>
    <a className="tm-navigate" href={legacy}>返回经典版 ↗</a>
  </>;
  const header = <header><Avatar size={desktop ? 40 : 36}/>
    <strong>{desktop && assistantName === 'Tomorrow' ? 'tomorrow' : assistantName}</strong>
    {!desktop && <button className="tm-close" aria-label="关闭菜单" onClick={close}><X size={19}/></button>}
  </header>;
  const chats = <Conversations threads={threads} current={current} chatCommand={chatCommand}/>;
  if (desktop) return <nav id="workspace-nav" className="tm-sidebar" aria-label="工作台">
    {header}{search}{chats}
    <div className="tm-side-group">{today}{tasks}{memory}</div>
    <details className="tm-side-group"><summary>发现与资料</summary>
      {discover}{resources}{personal}{extensions}
    </details>
    <div className="tm-side-group">{mine}</div>
  </nav>;
  return <Drawer close={close}>
    {header}
    <div className="tm-menu-body">
      {search}{chats}
      <p className="tm-section-label">发现</p>{today}{discover}
      <p className="tm-section-label">事务</p>{tasks}{memory}{resources}
      <p className="tm-section-label">我的</p>{mine}{personal}
      <p className="tm-section-label">工作台</p>{extensions}
    </div>
    <footer>
      <button className="tm-circle" aria-label="设置" onClick={() => go('mine')}><Settings size={22}/></button>
      <button className="tm-find" onClick={() => go('search')}><Search size={16}/>搜索</button>
      <button className="tm-circle" aria-label="开一个旁聊" onClick={() => chatCommand('side')}><SquarePen size={21}/></button>
    </footer>
  </Drawer>;
}
