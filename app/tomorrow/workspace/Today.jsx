import dynamic from 'next/dynamic';
import { Card } from '@/components/tomorrow/design';
import { useResource } from './api';
import { Empty, Result } from './Shared';

const Planner = dynamic(() => import('./Planner'), { loading: () => <p role="status">加载计划…</p> });
const Focus = dynamic(() => import('./Focus'), { loading: () => <p role="status">加载关注…</p> });

const DailyCards = dynamic(() => import('./DailyCards'));
const CheckIn = dynamic(() => import('./CheckIn'));

export default function Today({ prepareTask }) {
  const tasks = useResource('tasks?limit=50');
  return <><CheckIn prepareTask={prepareTask}/><div className="tm-columns">
    <section><h2>今日关注</h2>
      <Focus/>
      <DailyCards prepareTask={prepareTask} tasks={tasks}/>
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
      <a href="/tomorrow.html?tab=today">在经典版查看计划 →</a>
    </section>
  </div></>;
}
