import { Button, Modal } from '@/components/tomorrow/design';
import { Result, Empty } from './Shared';
import { useResource } from './api';

function starter(skill) {
  const sample = skill.examples?.[0] || '';
  const cut = sample.search(/[：:]/);
  return cut > 0 ? sample.slice(0, cut + 1) : sample || '帮我' + skill.name;
}

export default function ChatPickers({ tasks, close, fill }) {
  const resource = useResource(tasks ? 'tasks?limit=50' : 'skills');
  return <Modal title={tasks ? '从任务里选' : '我能帮你做'} onClose={close}>
    <Result resource={resource}>{data => {
      const rows = data.items.filter(row => tasks || row.enabled !== false);
      if (!rows.length) return <Empty>{tasks ? '暂无任务。' : '暂无可用技能，你也可以直接跟我说想做什么。'}</Empty>;
      if (tasks) return <div className="tm-stack">{rows.map(task =>
        <Button key={task.id} tone="quiet" onClick={() => fill('关于任务「' + task.title + '」，')}>{task.title}</Button>
      )}</div>;
      const groups = new Map();
      for (const row of rows) {
        const category = row.category || '其他';
        if (!groups.has(category)) groups.set(category, []);
        groups.get(category).push(row);
      }
      return <>
        {[...groups].map(([title, skills]) => <section key={title} className="tm-stack">
          <h3>{title}</h3>
          {skills.map(skill => <Button key={skill.id} tone="quiet" onClick={() => fill(starter(skill))}>
            <b>{skill.name}</b> · {skill.description?.split(/[。：]/)[0].replaceAll('用户', '你')}
          </Button>)}
        </section>)}
        <p className="subtle">点一下，我把开头写好，你接着说就行。</p>
      </>;
    }}</Result>
  </Modal>;
}
