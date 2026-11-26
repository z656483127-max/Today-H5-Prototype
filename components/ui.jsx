'use client';

import Link from 'next/link';

export function TabBar({ active }) {
  const tabs = [
    ['/today', 'Today'],
    ['/tasks', '任务'],
    ['/memory', '记忆'],
    ['/profile', '我的'],
  ];
  return (
    <div className="tabs">
      {tabs.map(([href, label]) => (
        <Link key={href} href={href} className={`tab ${active === href ? 'active' : ''}`}>
          {label}
        </Link>
      ))}
      <div className="tab-tools">
        <StateSwitch />
      </div>
    </div>
  );
}

// 演示用：切换「正常 / 空 / 加载中」三种状态
export function StateSwitch() {
  const links = [
    ['normal', '正常'],
    ['empty', '空'],
    ['loading', '加载中'],
  ];
  if (typeof window === 'undefined') return null;
  const cur = new URLSearchParams(window.location.search).get('state') || 'normal';
  return (
    <span className="state-switch">
      {links.map(([s, label]) => (
        <a key={s} className={cur === s ? 'on' : ''} href={`?state=${s}`}>
          {label}
        </a>
      ))}
    </span>
  );
}

export function EmptyState({ title = '还没有内容', desc, actionLabel, actionHref = '#' }) {
  return (
    <div className="empty-box">
      <div className="empty-icon">🫧</div>
      <div className="empty-title">{title}</div>
      {desc ? <div className="empty-desc">{desc}</div> : null}
      {actionLabel ? (
        <Link className="pill primary" href={actionHref}>
          {actionLabel}
        </Link>
      ) : null}
    </div>
  );
}

export function Skeleton({ lines = 3, card = false }) {
  if (card) {
    return (
      <div className="card skeleton-card">
        <div className="sk sk-tag" />
        <div className="sk sk-title" />
        <div className="sk sk-line" />
        <div className="sk sk-line short" />
        <div className="sk sk-block" />
      </div>
    );
  }
  return (
    <div className="skeleton-list">
      {Array.from({ length: lines }).map((_, i) => (
        <div className="sk-row" key={i}>
          <div className="sk sk-avatar" />
          <div style={{ flex: 1 }}>
            <div className="sk sk-line" />
            <div className="sk sk-line short" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function BlockRenderer({ blocks = [] }) {
  return (
    <div className="card-body">
      {blocks.map((b, i) => {
        if (b.type === 'text') return <div key={i}>{b.text}</div>;
        if (b.type === 'list')
          return (
            <ul className="list" key={i}>
              {b.items.map((x, j) => (
                <li key={j}>{x}</li>
              ))}
            </ul>
          );
        if (b.type === 'kv')
          return (
            <div className="kv" key={i}>
              {b.items.map((x, j) => (
                <div key={j}>
                  <b>{x.v}</b>
                  <span>{x.k}</span>
                </div>
              ))}
            </div>
          );
        if (b.type === 'timeline')
          return (
            <div className="timeline" key={i}>
              {b.items.map((x, j) => (
                <div className="row" key={j}>
                  <span className="t">{x.time}</span>
                  <span>{x.text}</span>
                </div>
              ))}
            </div>
          );
        if (b.type === 'progressCompare')
          return (
            <div className="pcmp" key={i}>
              {b.items.map((x, j) => (
                <div className="pcmp-row" key={j}>
                  <span className="pcmp-label">{x.label}</span>
                  <div className="pcmp-bar"><div style={{ width: Math.max(4, x.ratio * 100) + '%' }} /></div>
                  <span className="pcmp-val">{x.value}</span>
                </div>
              ))}
            </div>
          );
        if (b.type === 'grid')
          return (
            <div className="numgrid" key={i} style={{ gridTemplateColumns: 'repeat(' + Math.min(4, b.items.length) + ', 1fr)' }}>
              {b.items.map((x, j) => (
                <div className="numgrid-item" key={j}>
                  <div className="numgrid-n">{x.n}</div>
                  <div className="numgrid-k">{x.k}</div>
                </div>
              ))}
            </div>
          );
        if (b.type === 'image')
          return (
            <figure className="blk-image" key={i}>
              <img src={b.url} alt={b.alt || ''} />
              {b.caption ? <figcaption className="footnote">{b.caption}</figcaption> : null}
            </figure>
          );
        if (b.type === 'chart') {
          const max = Math.max(...b.data);
          return (
            <div className="blk-chart" key={i}>
              {b.label ? <div className="footnote">{b.label}</div> : null}
              {b.chart === 'line' ? (
                <svg viewBox="0 0 100 36" preserveAspectRatio="none" className="chart-svg">
                  <polyline
                    points={b.data.map((v, j) => (j / (b.data.length - 1)) * 100 + ',' + (34 - (v / max) * 30)).join(' ')}
                    fill="none" stroke="#3b82f6" strokeWidth="1.6"
                  />
                </svg>
              ) : (
                <div className="chart-bars">
                  {b.data.map((v, j) => <div key={j} style={{ height: Math.max(3, Math.round((v / max) * 40)) + 'px' }} />)}
                </div>
              )}
            </div>
          );
        }
        if (b.type === 'checklist')
          return (
            <div className="blk-checklist" key={i}>
              {b.items.map((x, j) => (
                <div className={'check-item' + (x.done ? ' done' : '')} key={j}>
                  <span className="box">{x.done ? '✓' : ''}</span>
                  <span>{x.text}</span>
                </div>
              ))}
            </div>
          );
        if (b.type === 'table')
          return (
            <table className="blk-table" key={i}>
              {b.head ? <thead><tr>{b.head.map((h, j) => <th key={j}>{h}</th>)}</tr></thead> : null}
              <tbody>
                {b.rows.map((row, j) => <tr key={j}>{row.map((c, k) => <td key={k}>{c}</td>)}</tr>)}
              </tbody>
            </table>
          );
        if (b.type === 'callout')
          return (
            <div className={'blk-callout ' + (b.tone || 'info')} key={i}>
              <span className="co-icon">{b.tone === 'warn' ? '⚠️' : b.tone === 'ok' ? '✅' : 'ℹ️'}</span>
              <span>{b.text}</span>
            </div>
          );
        if (b.type === 'link')
          return (
            <a className="blk-link" key={i} href={b.href || '#'} target="_blank" rel="noreferrer">
              {b.title}<span className="footnote">{b.desc}</span>
            </a>
          );
        if (b.type === 'quote')
          return (
            <div className="quote" key={i}>
              {b.text}
              {b.cite ? <div className="footnote">— {b.cite}</div> : null}
            </div>
          );
        return null;
      })}
    </div>
  );
}

export function ActionCard({ card, agentName = 'Today' }) {
  const fill = (payload) => {
    window.dispatchEvent(new CustomEvent('chat:fill', { detail: payload }));
    document.querySelector('.composer textarea')?.focus();
  };
  return (
    <article className={"card" + (card.feedback === 'useful' ? ' is-useful' : '')} style={{ borderLeft: '4px solid ' + (card.accent || '#e6eaf0') }}>
      <div className="card-top">
        {card.tagLabel ? <span className="tag accent">{card.tagLabel}</span> : <span className="tag">{card.kind}</span>}
        <button className="icon-btn" title="更多">⋯</button>
      </div>
      <h3>{card.title}</h3>
      {card.subtitle ? <div className="sub">{card.subtitle}</div> : null}
      <BlockRenderer blocks={card.body} />
      <div className="card-actions">
        {(card.actions || []).map((a) => (
          <button key={a.id} className={`pill ${a.variant === 'primary' ? 'primary' : ''}`} onClick={() => fill(a.label)}>
            {a.label}
          </button>
        ))}
        <button className="pill">问问 {agentName}</button>
        <button className="pill">👍 有用</button>
        <button className="pill">👎 不感兴趣</button>
        <button className="pill">✎ 调整</button>
      </div>
    </article>
  );
}

export function ListRow({ title, sub, tag, tagClass = '', right }) {
  return (
    <div className="row-item">
      <div className="row-main">
        <div className="row-title">{title}</div>
        {sub ? <div className="small">{sub}</div> : null}
      </div>
      {tag ? <span className={`tag ${tagClass}`}>{tag}</span> : null}
      {right ? <span className="row-right">{right}</span> : null}
    </div>
  );
}

export function Field({ label, children, hint }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div className="field-body">
        {children}
        {hint ? <div className="footnote">{hint}</div> : null}
      </div>
    </div>
  );
}

export function SectionTitle({ children, extra }) {
  return (
    <div className="section-title">
      <h2>{children}</h2>
      {extra ? <span className="footnote">{extra}</span> : null}
    </div>
  );
}

export function Progress({ value }) {
  return (
    <div className="progress">
      <div style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}
