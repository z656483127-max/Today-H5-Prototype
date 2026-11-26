import Link from 'next/link';
import { store } from '@/server/store';

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export default async function DiaryDetail({ params }) {
  const { date } = await params;
  const items = store.diaries.list({ limit: 100 });
  const item = items.find((d) => d.date === date) || items[0];
  const dt = item ? new Date(item.date + 'T00:00:00') : null;
  const weekday = dt && !Number.isNaN(dt.getTime()) ? WEEK[dt.getDay()] : '';
  const day = dt && !Number.isNaN(dt.getTime()) ? String(dt.getDate()) : '';
  return (
    <div className="page">
      <div className="page-head"><Link href="/diaries" className="footnote">← 返回日记</Link></div>
      {item ? (
        <div className="card">
          <div className="date-badge inline">
            <span className="weekday">{weekday}</span>
            <span className="daynum">{day}</span>
          </div>
          <h2 style={{ margin: '10px 0' }}>{item.title}</h2>
          <div className="card-body" style={{ whiteSpace: 'pre-wrap' }}>{item.diary}</div>
          <p className="footnote" style={{ marginTop: 12 }}>记录时间 {item.generatedAt || item.date} · 来源：自动日记</p>
        </div>
      ) : (
        <div className="small">没有找到这一天的日记</div>
      )}
    </div>
  );
}
