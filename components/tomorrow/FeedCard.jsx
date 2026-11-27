'use client';

// =====================================================================
// FeedCard —— Tomorrow 批次A 组件之一：信息流卡片（纯 UI，不接 API）。
//
// 契约注释：
//  - decision 四态：give_now(现在给) | give_brief(简洁形态) | later(稍后)
//    | skip(不给)。
//  - 判断理由 reason 与来源 source 均以 props 为准；来源缺失时展示空态，
//    绝不编造来源或推断内容。
//  - onAction 为可选操作回调（accept / later / skip），UI-only。
//
// Props 契约：
//  - feed: {id?, decision, reason?, source?} | null
//  - status: 'ready' | 'loading' | 'error' | 'empty'（默认 'ready'）
//  - error: {object:'error', code, message} | null
//  - onAction(action: 'accept' | 'later' | 'skip') —— 可选
// =====================================================================
import './styles.css';

const DECISION_LABEL = { give_now: '现在给', give_brief: '简洁形态', later: '稍后', skip: '不给' };
const DECISION_TONE = { give_now: 'tk-dec-now', give_brief: 'tk-dec-brief', later: 'tk-dec-later', skip: 'tk-dec-skip' };

export default function FeedCard({ feed = null, status = 'ready', error = null, onAction = null }) {
  if (status === 'loading') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-loading">内容加载中…（loading 态，无网络请求）</div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-error">
          <b>内容读取失败</b>
          <span className="tk-code">object: {error?.object ?? 'error'} · code: {error?.code ?? 'unknown'}</span>
          <span>{error?.message ?? '未知错误'}</span>
        </div>
      </div>
    );
  }
  if (status === 'empty' || !feed) {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-empty">暂无内容（空态，不编造）</div>
      </div>
    );
  }

  const decision = feed.decision ?? 'later';

  return (
    <div className="tk-frame">
      <header className="tk-head">
        <b>内容决策</b>
        <span className={`tk-badge ${DECISION_TONE[decision] ?? 'tk-dec-later'}`}>
          {DECISION_LABEL[decision] ?? decision}
        </span>
      </header>

      <div className="tk-reason">
        <span className="tk-axis-label">判断理由</span>
        <p>{feed.reason ? feed.reason : '（未提供，不推断）'}</p>
      </div>

      <div className="tk-source">
        <span className="tk-axis-label">来源</span>
        {feed.source ? (
          <p>来源：{feed.source}</p>
        ) : (
          <div className="tk-state tk-empty tk-source-empty">来源未提供（空态，不编造来源）</div>
        )}
      </div>

      {typeof onAction === 'function' ? (
        <div className="tk-actions">
          <button type="button" className="tk-btn tk-btn-mini" onClick={() => onAction('accept')}>
            接受
          </button>
          <button type="button" className="tk-btn tk-btn-mini" onClick={() => onAction('later')}>
            稍后
          </button>
          <button type="button" className="tk-btn tk-btn-mini" onClick={() => onAction('skip')}>
            跳过
          </button>
        </div>
      ) : null}
    </div>
  );
}
