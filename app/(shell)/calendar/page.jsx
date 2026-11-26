'use client';
import { CALENDAR_EVENTS } from '@/lib/fake';

export default function CalendarPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1>日程进展</h1>
        <span className="footnote" style={{ marginLeft: 'auto' }}>ⓘ 来源</span>
      </div>
      {CALENDAR_EVENTS.length === 0 ? (
        <div className="empty-box tall">
          <div className="cal-icon">📅</div>
          <div className="empty-title">暂无事件</div>
          <div className="empty-desc">连接日历后，日程会出现在这里</div>
        </div>
      ) : null}
    </div>
  );
}
