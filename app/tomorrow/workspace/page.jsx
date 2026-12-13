"use client";

import { useEffect, useRef, useState } from 'react';
import { CalendarDays, CheckSquare, Files, MessageCircle, User, Brain } from 'lucide-react';
import { DialogProvider } from '@/components/tomorrow/design/Dialogs';
import Today from './Today';
import dynamic from 'next/dynamic';
import { Monitor, Boundary } from './Monitor';
import { useResource } from './api';
import '@/components/tomorrow/design/system.css';
import './workspace.css';

const loading = () => <p role="status">正在加载…</p>;
const Tasks = dynamic(() => import('./Tasks'), { loading });
const Documents = dynamic(() => import('./Documents'), { loading });
const Memory = dynamic(() => import('./Memory'), { loading });
const Mine = dynamic(() => import('./Mine'), { loading });
const Chat = dynamic(() => import('./Chat'), { loading });
const pages = [
  ['今日', CalendarDays, Today, 'today'],
  ['任务', CheckSquare, Tasks, 'tasks'],
  ['文档', Files, Documents, 'chat'],
  ['对话', MessageCircle, Chat, 'chat'],
  ['记忆', Brain, Memory, 'memory'],
  ['我的', User, Mine, 'mine'],
];

export default function Workspace() {
  const [current, select] = useState(0);
  const heading = useRef(null);
  const navigating = useRef(false);
  useEffect(() => {
    if (navigating.current) {
      navigating.current = false;
      heading.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [current]);
  const [request, setRequest] = useState(null);
  function prepareTask(next) {
    setRequest(next);
    navigating.current = true;
    openChat(true);
    select(pages.findIndex(entry => entry[2] === Chat));
  }
  const [chatOpened, openChat] = useState(false);
  const [title, , Page, legacy] = pages[current];
  const settings = useResource('settings');
  const [saved, apply] = useState(null);
  const persona = useResource('persona');
  const [custom, updatePersona] = useState(null);
  const assistantName = custom?.name || persona.data?.persona?.name || 'Tomorrow';
  const prefs = saved || settings.data;
  return <div className="tm tm-workspace" data-theme={prefs?.theme || 'system'} data-size={prefs?.fontSize}>
    <DialogProvider>
    <Monitor/>
    <a className="tm-skip" href="#workspace-nav" onClick={event => {
      event.preventDefault();
      document.querySelector('#workspace-nav [aria-current]')?.focus();
    }}>跳到导航</a>
    <div className="tm-shell">
      <header className="tm-toolbar">
        <strong>{assistantName}</strong>
        <a href={'/tomorrow.html?tab=' + legacy}>返回经典版 ↗</a>
      </header>
      <main>
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        {Page !== Chat && <Boundary key={current}><Page prepareTask={prepareTask} settings={{ ...settings, data: prefs }} apply={apply} persona={custom ? { data: { persona: custom } } : persona} updatePersona={updatePersona}/></Boundary>}
        {chatOpened && <div hidden={Page !== Chat}><Boundary><Chat request={request} dismiss={() => setRequest(null)} assistantName={assistantName} visible={Page === Chat} voice={prefs?.voice}/></Boundary></div>}
      </main>
      <nav id="workspace-nav" aria-label="工作台">{pages.map(([label, Icon], index) =>
        <button key={label} aria-current={index === current ? 'page' : undefined} onClick={() => {
          if (pages[index][2] === Chat) openChat(true);
          if (index === current) {
            heading.current?.focus();
            window.scrollTo(0, 0);
          } else {
            navigating.current = true;
            select(index);
          }
        }}><Icon aria-hidden="true" size={21}/>{label}</button>)}
      </nav>
    </div>
    </DialogProvider>
  </div>;
}
