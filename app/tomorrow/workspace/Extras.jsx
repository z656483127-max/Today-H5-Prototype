import { useEffect, useRef, useState } from 'react';
import { Button, Card, Input, Modal } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api, useResource } from './api';
import { useVerified } from './useVerified';
import { Empty, RequestState, Result } from './Shared';

function Library() {
  const ask = useDialog();
  const model = useVerified('x9');
  async function remove(id) {
    if (!await ask('从资源库删除这条收藏？', { danger:true })) return;
    model.run(signal => api('x9?kind=library&id=' + encodeURIComponent(id), 'DELETE', undefined, signal),
      ({ library }, result) => {
        if (!result.ok || library.some(item => item.id === id)) throw Error('删除未核实，请重试读取。');
        return '已从资源库删除';
      });
  }
  return <>
    <RequestState {...model}/>
    {model.data?.library.map(item => <Card key={item.id}><p>{item.text}</p>
      <Button tone="quiet" disabled={model.locked} onClick={() => remove(item.id)}>删除</Button>
    </Card>)}
    {model.data && !model.data.library.length && <Empty>还没有收藏。</Empty>}
  </>;
}

function News() {
  const model = useVerified('x9/feed');
  const [prompt, edit] = useState(null);
  const [saving, save] = useState(false);
  const [error, fail] = useState('');
  const [collected, keep] = useState([]);
  const posts = model.data?.posts || [];
  async function collect(post) {
    const text = (post.title + (post.desc ? ' —— ' + post.desc : '')).slice(0, 300);
    fail('');
    save(true);
    try {
      const { item } = await api('x9', 'POST', { kind:'library', text });
      const { library } = await api('x9');
      if (!library.some(row => row.id === item.id)) throw Error('收藏未核实，请到资源库查看。');
      keep(old => [...old, post]);
    } catch (e) { fail(e.message); } finally { save(false); }
  }
  function update() {
    const text = prompt.trim();
    edit(null);
    model.run(signal => api('x9/feed', 'POST', { prompt:text }, signal), data => {
      if (data.prompt !== text) throw Error('版块说明与提交内容不一致。');
      return '版块说明已保存';
    });
  }
  return <>
    <div className="tm-actions">
      <Button tone="quiet" disabled={model.locked || !model.data} onClick={() => edit(model.data.prompt || '')}>版块说明</Button>
      <Button tone="quiet" disabled={model.busy} onClick={model.retry}>刷新</Button>
    </div>
    <RequestState {...model} fallback="正在看今天的资讯…"/>
    <RequestState error={error || (model.data?.ok === false && model.data.message)}/>
    {model.data && !posts.length && model.data.ok !== false && <Empty>这个版块还没有帖子。</Empty>}
    {posts.map((post,i) => <Card key={post.link || i}>
      <h3>{post.icon} {post.title}</h3><p>{post.desc}</p>
      <p className="subtle">{post.source} {post.publishedAt && new Date(post.publishedAt).toLocaleDateString('zh-CN')}</p>
      <div className="tm-actions">
        <Button tone="quiet" disabled={saving || collected.includes(post)} onClick={() => collect(post)}>
          {collected.includes(post) ? '已收藏' : '♡ 收藏'}</Button>
        {/^https?:\/\//i.test(post.link) && <a href={post.link} target="_blank" rel="noreferrer">原文</a>}
      </div>
    </Card>)}
    {prompt !== null && <Modal title="版块说明" onClose={() => edit(null)}>
      <textarea aria-label="你想看什么" rows={6} value={prompt} onChange={e => edit(e.target.value)}/>
      <Button disabled={!prompt.trim()} onClick={update}>保存</Button>
    </Modal>}
  </>;
}

function Search({ threads, go, chatCommand }) {
  const [query, find] = useState('');
  const field = useRef(null);
  useEffect(() => { field.current?.querySelector('input')?.focus(); }, []);
  return <div ref={field}>
    <Input label="搜索" type="search" value={query} onChange={e => find(e.target.value)} placeholder="对话、任务、卡片和记忆"/>
    {query.trim() ? <Matches query={query.trim().toLowerCase()} threads={threads} go={go} chatCommand={chatCommand}/> :
      <p className="subtle">输入关键词，搜全部对话、任务、卡片和记忆。</p>}
  </div>;
}

function Matches({ query, threads, go, chatCommand }) {
  const [data, set] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const groups = [];
    const missed = [];
    const sources = [
      ['任务','tasks?limit=50','tasks'], ['记忆','memory?scope=global','memory'],
      ['卡片','feed?view=today','today'],
      ...threads.items.map(t => [t.title, 'messages?limit=50&conversationId=' + encodeURIComponent(t.id), 'chat', t.id]),
    ];
    async function load() {
      set(null);
      for (const [label,path,page,id] of sources) {
        if (signal.aborted) return;
        try {
          const result = await api(path, 'GET', undefined, signal);
          groups.push({ label, page, id, rows:result.items.map(item => item.text || item.title).filter(Boolean) });
        } catch { missed.push(label); }
        if (!signal.aborted) set({ groups:[...groups], missed:[...missed], busy:groups.length + missed.length < sources.length });
      }
    }
    load();
    return () => controller.abort();
  }, [threads.items, attempt]);
  const matches = data?.groups.map(group => ({ ...group,
    rows:group.rows.filter(row => row.toLowerCase().includes(query)).slice(0,12) })).filter(group => group.rows.length);
  return <>
    <p className="subtle">每个会话和任务检索最近 50 条，卡片检索今日信息流。</p>
    <RequestState busy={!data || data.busy} error={data?.missed.length ? '未能读取：' + data.missed.join('、') : ''}
      retry={() => retry(n => n+1)}/>
    {matches?.map(({ label, page, id, rows }) => <Card key={id || page}><h3>{label}</h3>
      {rows.map((row,i) => <Button key={i} tone="quiet" onClick={() => page === 'chat'
        ? chatCommand(id === 'main' ? 'main' : 'side', id) : go(page, page === 'today' ? 'activity' : undefined)}>
        {row.slice(0,100)}</Button>)}</Card>)}
    {data && !data.busy && !matches.length && !data.missed.length && <Empty>没有找到匹配的内容。</Empty>}
  </>;
}

function OverviewGroup({ title, path }) {
  const resource = useResource(path);
  return <><h3>{title}</h3><Result resource={resource}>{data => {
    const rows = data.layers || data.muse || data.items || [];
    return <Card>{rows.length ? rows.map((row,i) => <p key={i}>{row.label || row.text || row.name || row.title}</p>) :
      <p className="subtle">暂时没有记录。</p>}</Card>;
  }}</Result></>;
}

function Ideas() {
  const resource = useResource('x9/ideas');
  return <Result resource={resource} fallback="正在按你的记忆和任务想点子…">{data =>
    data.ok === false ? <RequestState error={data.message || '暂时想不出有依据的点子。'} retry={resource.reload}/> :
    data.groups?.length ? data.groups.map(group => <section key={group.name}>
      <h3>{group.name}</h3>{group.ideas.map(item => <Card key={item.title}>
        <h3>{item.title}</h3><p>{item.promise}</p>
      </Card>)}</section>) : <Empty>暂时没有有依据的点子。</Empty>}</Result>;
}

function Guardian() {
  const resource = useResource('guardian/status');
  return <Result resource={resource}>{data => <Card>
    <h3>{data.running ? '云端运行中' : '还没连上云端'}</h3>
    <p>上次活跃 · {data.lastHeartbeat || '暂无心跳记录'}</p><p>守护范围 · {data.scope?.join(' / ') || '还没定'}</p>
    <Button tone="quiet" onClick={resource.reload}>刷新状态</Button>
  </Card>}</Result>;
}

export default function Extras({ section, ...props }) {
  if (section === 'search') return <Search {...props}/>;
  if (section === 'activity') return <News/>;
  if (section === 'library') return <Library/>;
  if (section === 'ideas') return <Ideas/>;
  if (section === 'guardian') return <Guardian/>;
  return <>
    <OverviewGroup title="它能为你做什么" path="capabilities"/>
    <OverviewGroup title="你身边的人" path="atlas"/>
    <OverviewGroup title="一些反复出现的规律" path="patterns"/>
    <OverviewGroup title="值得留意的地方" path="risk-watch"/>
  </>;
}
