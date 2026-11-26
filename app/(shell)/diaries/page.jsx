'use client';
import Link from 'next/link';
import { DIARIES } from '@/lib/fake';

export default function DiariesPage() {
  return (
    <div className="page">
      <div className="page-head"><h1>日记</h1><span className="footnote">2026 年 11 月</span></div>
      <div className="diary-grid">
        {DIARIES.map((d) => (
          <Link key={d.date} href={'/diary/' + d.date} className="diary-card">
            <div className="date-badge">
              <span className="weekday">{d.weekday}</span>
              <span className="daynum">{d.day}</span>
            </div>
            <div className="row-title">{d.title}</div>
            <div className="small">{d.excerpt}</div>
          </Link>
        ))}
      </div>
    </div>
  );
}
