import Planner from './Planner';
import { Card } from '@/components/tomorrow/design';
import { useResource } from './api';
import { Empty, Result } from './Shared';

export default function Today() {
  const feed = useResource('feed?view=today');
  const tasks = useResource('tasks?limit=50');
  return <div className="tm-columns">
    <section><h2>今日关注</h2>
      <Result resource={feed}>{({ items }) => items.length ? items.map((item, i) =>
        <Card key={item.id || i}>
          <h3>{item.title || item.card?.elements?.title || '今日动态'}</h3>
          <p>{item.brief?.conclusion || item.card?.elements?.conclusion || item.summary}</p>
          {item.brief?.source?.url && /^https?:\/\//i.test(item.brief?.source?.url) && <a href={item.brief?.source?.url} rel="noreferrer" target="_blank">阅读原文 ↗</a>}
        </Card>) : <Empty>暂时没有新动态。</Empty>}</Result>
    </section>
    <section><h2>接下来</h2>
      <Result resource={tasks}>{({ items }) => {
        const pending = items.filter(t => t.disposition === 'pending').slice(0, 4);
        return pending.length ? pending.map(t => <Card key={t.id}>
          <a href={'/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(t.id)}>{t.title}</a>
          <p>{t.summary}</p>
        </Card>) : <Empty>最近没有待办。</Empty>;
      }}</Result>
      <Planner/>
      <a href="/tomorrow.html?tab=today">查看完整日程、习惯与目标 →</a>
    </section>
  </div>;
}
