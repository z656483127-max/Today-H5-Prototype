'use client';
import { EmptyState } from '@/components/ui';

// EVIDENCE: A(观察) -- 实测 /calendar 无独立数据请求，仅空态「日程进展 / 暂无事件 / ⓘ 来源」
// 非空态需要连接日历（C 级，待取证）
export default function CalendarPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1>日程进展</h1>
        <span className="footnote" style={{ marginLeft: 'auto' }}>ⓘ 来源</span>
      </div>
      <div className="empty-box tall">
        <div className="empty-title">暂无事件</div>
        <div className="empty-desc">连接日历后，日程会出现在这里</div>
      </div>
    </div>
  );
}
