'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getBatches, getBriefs, getPreferences, postFeedback } from '@/lib/api';
import { ActionCard, EmptyState, Skeleton } from '@/components/ui';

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
