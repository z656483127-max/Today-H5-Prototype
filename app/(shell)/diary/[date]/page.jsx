import Link from 'next/link';
import { DIARIES } from '@/lib/fake';

export default async function DiaryDetail({ params }) {
  const { date } = await params;
  const item = DIARIES.find((d) => d.date === date) || DIARIES[0];
  return (
    <div className="page">
      <div className="page-head"><Link href="/diaries" className="footnote">← 返回日记</Link></div>
      <div className="card">
        <div className="date-badge inline">
          <span className="weekday">{item.weekday}</span>
          <span className="daynum">{item.day}</span>
        </div>
        <h2 style={{ margin: '10px 0' }}>{item.title}</h2>
        <div className="card-body">
          <p>{item.excerpt}</p>
          <p>这一天留下的记录很少。早上照例发了一次简报，之后到晚上才有一次真正的对话——我问它今天记住什么，它说只记得一句：结构已经定了，名字还空着。</p>
          <p className="footnote">记录时间 2026-11-24 22:41 · 来源：自动日记</p>
        </div>
      </div>
    </div>
  );
}
