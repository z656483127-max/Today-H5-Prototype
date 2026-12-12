"use client";

import { useState } from 'react';
import { CalendarDays, CheckSquare, Files } from 'lucide-react';
import Today from './Today';
import Tasks from './Tasks';
import Documents from './Documents';
import '@/components/tomorrow/design/system.css';
import './workspace.css';

const pages = [
  ['今日', CalendarDays, Today, 'today'],
  ['任务', CheckSquare, Tasks, 'tasks'],
  ['文档', Files, Documents, 'chat'],
];

export default function Workspace() {
  const [current, select] = useState(0);
  const [title, , Page, legacy] = pages[current];
  return <div className="tm tm-workspace">
    <div className="tm-shell">
      <header className="tm-toolbar">
        <strong>Tomorrow</strong>
        <a href={'/tomorrow.html?tab=' + legacy}>返回经典版 ↗</a>
      </header>
      <main>
        <h1 aria-live="polite">{title}</h1>
        <Page/>
      </main>
      <nav aria-label="工作台">{pages.map(([label, Icon], index) =>
        <button key={label} aria-current={index === current ? 'page' : undefined} onClick={() => {
          select(index);
          window.scrollTo(0, 0);
        }}><Icon aria-hidden="true" size={21}/>{label}</button>)}
      </nav>
    </div>
  </div>;
}
