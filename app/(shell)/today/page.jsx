'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getBatches, getBriefs, getPreferences, postFeedback } from '@/lib/api';
import { ActionCard, EmptyState, Skeleton } from '@/components/ui';
import { feedList, disposition, feedbackRecord, feedbackRevoke, taskState } from '@/lib/tomorrowClient';

const ACCENTS = { morning_brief: '#3b82f6', evening_brief: '#a855f7', feed: '#3b82f6' };
const KIND_LABEL = { morning_brief: '早间简报', evening_brief: '晚间复盘' };

function fill(text) {
  window.dispatchEvent(new CustomEvent('chat:fill', { detail: text }));
  document.querySelector('.composer textarea')?.focus();
}

function widgetToCard(w, batch) {
  const m = w.manifest || {};
  const acts = (m.slots?.actions?.defaultValue || []).map((a) => ({
    id: a.id, label: a.label, variant: a.variant === 'primary' ? 'primary' : undefined,
  }));
  return {
    id: w.id,
    kind: batch.kind,
    tagLabel: KIND_LABEL[batch.kind] || batch.kind,
    accent: ACCENTS[batch.kind] || '#3b82f6',
    title: m.name || m.id,
    subtitle: null,
    body: m.summary ? [{ type: 'text', text: m.summary }] : [],
    actions: acts,
    _actions: m.slots?.actions?.defaultValue || [],
    _widgetId: w.id,
  };
}

export default function TodayPage() {
  const [state, setState] = useState('loading');
  const [batches, setBatches] = useState([]);
  const [briefs, setBriefs] = useState([]);
  const [prefs, setPrefs] = useState(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState({});

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [b, br, p] = await Promise.all([getBatches(10), getBriefs(), getPreferences()]);
        if (!alive) return;
        setBatches(b.batches || []);
        setBriefs(br.data?.items || []);
        setPrefs(p.data || null);
        setState((b.batches || []).length ? 'ready' : 'empty');
      } catch (e) {
        if (!alive) return;
        setError(e.message);
        setState('empty');
      }
    })();
    return () => { alive = false; };
  }, []);

  async function sendFeedback(widgetId, kind) {
    setFeedback((f) => ({ ...f, [widgetId]: kind }));
    try { await postFeedback(widgetId, kind); } catch {}
  }

  const [generating, setGenerating] = useState(false);
  async function generate() {
    setGenerating(true);
    try {
      await fetch('/api/today-pages/v2/briefs/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'morning_brief' }) });
      const b = await getBatches(10);
      setBatches(b.batches || []);
    } catch (e) { setError(e.message); } finally { setGenerating(false); }
  }

  const brief = briefs.find((b) => b.id === 'morning') || briefs[0];
  const eveningBrief = briefs.find((b) => b.id === 'evening');
  const prefDesc = prefs?.morning?.description || '';
  const editEntry = brief?.contentPreferenceEditEntry?.chatMessage || '';
  const morningEnabled = brief ? brief.enabled !== false : true;

  function editPreference() {
    if (editEntry) fill(editEntry);
    else fill('我想调整我的早间简报内容');
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>今天</h1>
        <span className="footnote" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {brief ? `${brief.name} · ${brief.scheduleDisplayText || ''} · v${brief.version}` : '数据来自本地后端'}
          {morningEnabled ? (
            <button className="pill primary" onClick={generate} disabled={generating}>{generating ? '生成中…' : '生成早报'}</button>
          ) : (
            <span className="tag">早报已关闭{eveningBrief ? '' : ''}</span>
          )}
        </span>
      </div>

      <TomorrowFeed />

      {prefDesc ? (
        <div className="pref-bar">
          <span>⚙</span>
          <div><b>内容偏好设置：</b>{prefDesc}</div>
          <button className="link-like" onClick={editPreference}>调整</button>
        </div>
      ) : null}

      {state === 'loading' ? (
        <div className="grid">{[1, 2, 3, 4].map((i) => <Skeleton key={i} card />)}</div>
      ) : state === 'empty' ? (
        <EmptyState title="北京时间线为空" desc={error || '后端还没有批次数据'} actionLabel="重新载入" actionHref="/today" />
      ) : (
        batches.map((batch) => (
          <div key={batch.id} className="batch">
            <div className="batch-title">
              {KIND_LABEL[batch.kind] || batch.kind} · {new Date(batch.pushedAt).toLocaleDateString('zh-CN')} · {batch.widgets.length} 张卡片
            </div>
            <div className="grid">
              {batch.widgets.map((w) => {
                const card = widgetToCard(w, batch);
                return (
                  <article className="card" key={card.id} style={{ borderLeft: '4px solid ' + card.accent }}>
                    <div className="card-top">
                      <span className="tag accent">{card.tagLabel}</span>
                      <span className="footnote">{w.manifest?.type} · {w.bundle?.bytes || 0}B</span>
                    </div>
                    <h3>{card.title}</h3>
                    {card.body.map((blk, i) => <p className="small" key={i} style={{ margin: '6px 0 0' }}>{blk.text}</p>)}
                    <div className="card-actions">
                      {(card._actions || []).map((a) => (
                        <button key={a.id} className={`pill ${a.variant === 'primary' ? 'primary' : ''}`} onClick={() => fill(a.payload?.text || a.label)}>
                          {a.label}
                        </button>
                      ))}
                      <button className={`pill ${feedback[card.id] === 'useful' ? 'primary' : ''}`} onClick={() => sendFeedback(card.id, 'useful')}>{feedback[card.id] === 'useful' ? '👍 已反馈' : '👍 有用'}</button>
                      <button className={`pill ${feedback[card.id] === 'not_interested' ? 'primary' : ''}`} onClick={() => sendFeedback(card.id, 'not_interested')}>{feedback[card.id] === 'not_interested' ? '👎 已反馈' : '👎 不感兴趣'}</button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

// 缝合：今天页真实判断卡片（读 /api/tomorrow/feed，同一 taskId 可回任务页）
const DEC_LABEL = { give_now: '现在给', give_brief: '简洁形态', later: '稍后', skip: '不给' };
const DEC_TONE = { give_now: 'accent', give_brief: '', later: 'accent', skip: '' };

function TomorrowFeed() {
  const [state, setState] = useState('loading');
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const r = await feedList();
      if (!r.ok) { setState(r.unavailable ? 'unavailable' : 'error'); return; }
      setItems(r.items || []);
      setState((r.items || []).length ? 'ready' : 'empty');
    } catch (e) { setState('empty'); }
  };
  useEffect(() => {
    load();
    const onUpd = () => load();
    window.addEventListener('tomorrow:updated', onUpd);
    return () => window.removeEventListener('tomorrow:updated', onUpd);
  }, []);
  const act = async (id, action) => {
    if (busy) return;
    setBusy(true);
    try { await disposition(id, action); await load(); } finally { setBusy(false); }
  };
  const actFeedback = async (id, kind) => {
    if (busy) return;
    setBusy(true);
    try { await feedbackRecord({ taskId: id, kind }); await load(); } finally { setBusy(false); }
  };
  const actRevoke = async (feedbackId) => {
    if (busy) return;
    setBusy(true);
    try { await feedbackRevoke(feedbackId); await load(); } finally { setBusy(false); }
  };
  const actMute = async (id) => {
    if (busy) return;
    setBusy(true);
    try { await taskState(id, 'muted'); await load(); } finally { setBusy(false); }
  };
  return (
    <div className="batch">
      <div className="batch-title">行动清单 · 判断卡片（规则版 · 真实任务成果，同一 taskId）</div>
      {state === 'unavailable' ? (
        <div className="small">
          演示会话不可用（需 TOMORROW_DEMO_SESSION=1），本区暂不读真实数据。
          <button className="link-like" onClick={load}>重试建立会话</button>
        </div>
      ) : null}
      {state === 'error' ? (
        <div className="small">
          行动清单读取失败（接口错误），不代表没有数据。
          <button className="link-like" onClick={load}>重试</button>
        </div>
      ) : null}
      {state === 'empty' ? <div className="small">还没有已保存的行动清单。在左下对话输入待办，确认后会出现在这里。</div> : null}
      {state === 'ready' ? (
        <div className="grid">
          {items.map((f) => (
            <article className="card" key={f.id} style={{ borderLeft: '4px solid #3b82f6' }}>
              <div className="card-top">
                <span className={'tag ' + (DEC_TONE[f.decision] || '')}>{DEC_LABEL[f.decision] || f.decision}</span>
                <span className="footnote">{f.executionStatus} · {f.disposition}</span>
              </div>
              <div className="small">结论</div><h3>{f.brief?.conclusion || f.title}</h3>
              <dl className="small">
                <dt>依据</dt><dd>{f.brief?.evidence?.length ? f.brief.evidence.join('；') : '未记录依据'}</dd>
                <dt>不确定</dt><dd>{f.brief?.uncertainties?.length ? f.brief.uncertainties.join('；') : f.brief?.uncertaintyRecorded ? '规则整理未标出待确认项；不代表内容已核实' : '未记录不确定信息'}</dd>
                <dt>出处</dt><dd>{f.brief?.source?.text || '原文来源 UNKNOWN'} · taskId：{f.id}{f.brief?.source?.runId ? ' · runId：' + f.brief.source.runId : ''}</dd>
              </dl>
              <p className="small" style={{ margin: '6px 0 0' }}>{f.reason}</p>

              <div className="small" style={{ margin: '4px 0 0', opacity: 0.7 }}>taskId：{f.id}</div>
              <div className="card-actions">
                {f.disposition === 'pending' ? (
                  <>
                    <button className="pill primary" disabled={busy} onClick={() => act(f.id, 'complete')}>完成</button>
                    <button className="pill" disabled={busy} onClick={() => act(f.id, 'defer')}>稍后</button>
                  </>
                ) : (
                  <button className="pill" disabled={busy} onClick={() => act(f.id, 'restore')}>恢复待办</button>
                )}
                {(f.feedbackItems || []).length > 0 ? (
                  <>
                    <span className="tag">已反馈：{(f.feedbackKinds || []).join('/')}</span>
                    <button className="pill" disabled={busy} onClick={() => actRevoke(f.feedbackItems[0].id)}>撤回反馈</button>
                  </>
                ) : (
                  <>
                    <button className="pill" disabled={busy} onClick={() => actFeedback(f.id, 'not_interested')}>不感兴趣</button>
                    <button className="pill" disabled={busy} onClick={() => actFeedback(f.id, 'dismiss')}>忽略</button>
                  </>
                )}
                <button className="pill" disabled={busy} onClick={() => actMute(f.id)}>禁提</button>
              </div>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}
