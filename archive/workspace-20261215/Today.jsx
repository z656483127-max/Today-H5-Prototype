import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import MenuButton from './MenuButton';
import Avatar from './Avatar';
import { useResource } from './api';
import './today-classic.css';

const loading = () => <p role="status">正在加载…</p>;
const TodayMore = dynamic(() => import('./TodayMore'), { loading });
const DailyCards = dynamic(() => import('./DailyCards'), { loading });
const CheckIn = dynamic(() => import('./CheckIn'));
const Diary = dynamic(() => import('./Diary'), { loading });

function Greeting({ go, assistantName }) {
  const [now, set] = useState(null);
  useEffect(() => {
    const tick = () => { if (!document.hidden) set(new Date()); };
    tick();
    const timer = setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const h = now?.getHours();
  const word = h < 6 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
  return <header className="td-greeting">
    <button type="button" aria-label={assistantName + ' 的形象，点一下进入形象页调大小'}
      onClick={() => go('mine', 'appearance')}><Avatar size={56}/></button>
    <div>
      <p>{now && (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日 · 星期' + '日一二三四五六'[now.getDay()]}</p>
      <h2>{now && word + '。'}</h2>
    </div>
  </header>;
}

export default function Today({ openMenu, prepareTask, go, assistantName, tool, onHandled }) {
  const tasks = useResource('tasks?limit=50');
  const more = useRef(null);
  const [loaded, load] = useState(false);
  const [expanded, expand] = useState(false);
  useEffect(() => {
    if (tool) {
      more.current.open = true;
      load(true);
    }
  }, [tool]);
  return <div className="td-page">
    <div className="td-top"><MenuButton openMenu={openMenu}/></div>
    <Greeting go={go} assistantName={assistantName}/>
    <CheckIn prepareTask={prepareTask}/>
    <DailyCards prepareTask={prepareTask} tasks={tasks}/>
    <Diary/>
    <details className="td-more" ref={more} onToggle={e => {
      expand(e.currentTarget.open);
      if (e.currentTarget.open) load(true);
    }}>
      <summary>更多：快捷入口、此刻情境、判断与回顾</summary>
      {loaded && <TodayMore go={go} prepareTask={prepareTask} tasks={tasks}
        visible={expanded} tool={tool} onHandled={onHandled}/>}
    </details>
  </div>;
}
