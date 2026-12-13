"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { DialogProvider } from '@/components/tomorrow/design/Dialogs';
import { Monitor, Boundary } from './Monitor';
import { useResource } from './api';
import { useAppearance } from './Avatar';
import MenuButton from './MenuButton';
import '@/components/tomorrow/design/system.css';
import './workspace.css';
import './navigation.css';

const loading = () => <p role="status">正在加载…</p>;
const Chat = dynamic(() => import('./Chat'), { loading });
const Navigation = dynamic(() => import('./Navigation'), { loading });
const Extras = dynamic(() => import('./Extras'), { loading });
const pages = {
  today: dynamic(() => import('./Today'), { loading }),
  tasks: dynamic(() => import('./Tasks'), { loading }),
  documents: dynamic(() => import('./Documents'), { loading }),
  memory: dynamic(() => import('./Memory'), { loading }),
  mine: dynamic(() => import('./Mine'), { loading }),
};
const tabs = { chat:'对话', today:'明天', tasks:'任务', memory:'记忆', mine:'我的' };
const titles = { ...tabs, documents:'文档', search:'搜索', activity:'动态', ideas:'点子',
  library:'资源库', system:'全景', guardian:'云端守护' };
const paths = {
  chat: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-2.9-.35-4.1-.97L3 20l.97-5.4A8.5 8.5 0 1 1 21 11.5Z',
  tasks: 'M10 6.2h10M10 12h10M10 17.8h10 M3.2 6.4l1.1 1.1 2-2.2M3.2 12.2l1.1 1.1 2-2.2M3.2 18l1.1 1.1 2-2.2',
  memory:'M7 4h10a1 1 0 0 1 1 1v15l-6-4.2L6 20V5a1 1 0 0 1 1-1z',
};
function Tabbar({ current, go }) {
  return <nav id="workspace-nav" aria-label="工作台">{Object.entries(tabs).map(([id, label]) =>
    <button key={id} aria-current={current === id ? 'page' : undefined} onClick={() => go(id)}>
      {id === 'today' ? <img width="27" height="27" src="/assets/ob-2239d67fc50e0d4b.png" alt=""/> :
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {paths[id] ? <path d={paths[id]}/> : <>
            <circle cx="12" cy="12" r="8.8"/><circle cx="12" cy="9.4" r="2.7"/>
            <path d="M6.4 17.9c1.1-2.4 3.1-3.6 5.6-3.6s4.5 1.2 5.6 3.6"/>
          </>}
        </svg>}
      <span>{label}</span>
    </button>)}</nav>;
}

export default function Workspace() {
  const [route, setRoute] = useState({ id:'chat' });
  const { id, tool } = route;
  const [desktop, desktopMode] = useState(false);
  const [menu, showMenu] = useState(false);
  const [request, setRequest] = useState(null);
  const [chatAction, command] = useState(null);
  const [threads, setThreads] = useState({ items:[], active:'main' });
  const onThreads = useCallback((items, active, preview) => setThreads({ items, active, preview }), []);
  const [saved, apply] = useState(null);
  const [custom, updatePersona] = useState(null);
  const { color } = useAppearance();
  const settings = useResource('settings');
  const persona = useResource('persona');
  const assistantName = custom?.name || persona.data?.persona?.name || 'Tomorrow';
  const prefs = saved || settings.data;
  const heading = useRef(null);
  const navigating = useRef(false);
  const start = useRef(null);
  const previous = useRef('chat');
  const Page = pages[id] || Extras;
  const sub = !(id in tabs);
  useEffect(() => {
    const layout = matchMedia('(min-width: 1024px)');
    const update = () => {
      desktopMode(layout.matches);
      showMenu(false);
    };
    update();
    layout.addEventListener('change', update);
    const tab = new URLSearchParams(location.search).get('tab');
    if (Object.hasOwn(titles, tab)) setRoute({ id:tab });
    return () => layout.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!navigating.current) return;
    navigating.current = false;
    heading.current?.focus({ preventScroll:true });
    window.scrollTo(0, 0);
  }, [route]);
  function go(next, tool) {
    if (!Object.hasOwn(titles, next)) return;
    if (!sub) previous.current = id;
    showMenu(false);
    navigating.current = true;
    setRoute({ id:next, tool });
    if (location.search.includes('tab=')) {
      const url = new URL(location.href);
      url.searchParams.set('tab', next);
      history.replaceState(history.state, '', url);
    }
  }
  const back = () => go(previous.current);
  function chatCommand(name, id) {
    command({ name, id });
    go('chat');
  }
  function prepareTask(next) {
    setRequest(next);
    go('chat');
  }
  const openMenu = () => showMenu(true);
  const common = { openMenu, assistantName, go, chatCommand, prepareTask, back,
    settings:{ ...settings, data:prefs }, apply, persona:custom ? { data:{ persona:custom } } : persona, updatePersona };
  const legacy = '/tomorrow.html?tab=' + (sub ? previous.current : id);
  return <div className="tm tm-workspace" data-theme={prefs?.theme || 'system'} data-size={prefs?.fontSize}
    data-chat-accent={color} data-page={id}>
    <DialogProvider>
      <Monitor/>
      <a className="tm-skip" href="#workspace-nav" onClick={event => {
        event.preventDefault();
        const nav = document.getElementById('workspace-nav');
        (nav?.querySelector('[aria-current]') || nav?.querySelector('button'))?.focus();
      }}>跳到导航</a>
      {(desktop || menu) && <Boundary><Navigation desktop={desktop} current={id} threads={threads}
        legacy={legacy} close={() => showMenu(false)} {...common}/></Boundary>}
      <div className="tm-shell" onTouchStart={e => {
        const touch = e.touches[0];
        start.current = !desktop && touch.clientX < 24 && e.touches.length === 1 ? touch : null;
      }} onTouchEnd={e => {
        const from = start.current;
        const end = e.changedTouches[0];
        if (from && end.clientX - from.clientX > 70 && Math.abs(end.clientY - from.clientY) < 45) openMenu();
        start.current = null;
      }}>
        <main>
          <h1 ref={heading} tabIndex={-1} className="tm-screen-title">{titles[id]}</h1>
          {id !== 'chat' && <Boundary key={id}>
            {sub ? <section className="tm-secondary">
              <header><MenuButton openMenu={openMenu}/><h2>{titles[id]}</h2><button onClick={back}>返回</button></header>
              <Page section={id} threads={threads} {...common}/>
            </section> : <Page tool={tool} {...common} onHandled={() => setRoute(old => old.tool ? { id:old.id } : old)}/>}
          </Boundary>}
          <div hidden={id !== 'chat'}><Boundary>
            <Chat request={request} dismiss={() => setRequest(null)} visible={id === 'chat'} voice={prefs?.voice}
              chatAction={chatAction} onHandled={() => command(null)} onThreads={onThreads} {...common}/>
          </Boundary></div>
        </main>
        {!desktop && <Tabbar current={sub ? previous.current : id} go={go}/>}
      </div>
    </DialogProvider>
  </div>;
}
