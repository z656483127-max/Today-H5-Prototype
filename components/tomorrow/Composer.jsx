'use client';

// =====================================================================
// Composer —— Tomorrow 批次A 组件之一：请求撰写器（纯 UI，不接 API）。
//
// 契约注释（冻结 DTO 批次A）：
//  - RequestContext {actorId, sessionId, requestId} 由服务端构造；
//    本组件不收集、不提交、不展示这三个字段（body 不得授予）。
//  - operationId 按业务载荷稳定（同载荷复用 / 异载荷 conflict），
//    由服务端判定；UI 不做去重。
//  - 未确认不产生结果：onSubmit 只生成预览；onConfirm 才把草稿交给宿主
//    产生结果；onConfirm 未传入时确认按钮禁用。
//  - 错误统一 {object:'error', code, message}；本组件按该结构消费 error。
//
// Props 契约：
//  - status: 'ready' | 'loading' | 'error' | 'empty'（默认 'ready'）
//  - error: {object:'error', code, message} | null —— error 态展示
//  - initialDraft: {title?, items?, basis?, toConfirm?} | null —— 预填
//  - onSubmit(draft)   —— 提交 → 生成预览（不产生结果）
//  - onConfirm(draft)  —— 确认（由宿主产生结果）
//  - onReject(draft)   —— 拒绝（退回编辑）
//  - onCancel()        —— 取消（退回编辑并通知宿主）
//  - disabled: boolean
// =====================================================================
import { useState } from 'react';
import './styles.css';

export default function Composer({
  status = 'ready',
  error = null,
  initialDraft = null,
  onSubmit = null,
  onConfirm = null,
  onReject = null,
  onCancel = null,
  disabled = false,
}) {
  const [phase, setPhase] = useState('edit'); // 'edit' | 'preview'
  const [draft, setDraft] = useState({
    title: initialDraft?.title ?? '',
    items: initialDraft?.items ?? '',
    basis: initialDraft?.basis ?? '',
    toConfirm: initialDraft?.toConfirm ?? '',
  });

  const update = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));
  const canSubmit = phase === 'edit' && draft.title.trim().length > 0 && !disabled;

  const handleSubmit = () => {
    if (typeof onSubmit === 'function') onSubmit({ ...draft });
    setPhase('preview');
  };
  const handleConfirm = () => {
    // 未确认不产生结果：只有点击「确认」才会走到这里。
    if (typeof onConfirm === 'function') onConfirm({ ...draft });
  };
  const handleReject = () => {
    if (typeof onReject === 'function') onReject({ ...draft });
    setPhase('edit');
  };
  const handleCancel = () => {
    if (typeof onCancel === 'function') onCancel();
    setPhase('edit');
  };

  if (status === 'loading') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-loading">正在提交…（loading 态，无网络请求）</div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-error">
          <b>提交出错</b>
          <span className="tk-code">object: {error?.object ?? 'error'} · code: {error?.code ?? 'unknown'}</span>
          <span>{error?.message ?? '未知错误'}</span>
          <button type="button" className="tk-btn" onClick={() => setPhase('edit')}>返回编辑</button>
        </div>
      </div>
    );
  }
  if (status === 'empty') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-empty">没有可编辑的草稿（空态，不编造内容）</div>
      </div>
    );
  }

  return (
    <div className="tk-frame">
      <header className="tk-head">
        <b>撰写请求</b>
        <span className="tk-note">提交仅生成预览；确认后由宿主产生结果，未确认不产生结果。</span>
      </header>

      {phase === 'edit' ? (
        <div className="tk-form">
          <label className="tk-field">
            <span className="tk-field-label">标题</span>
            <input
              type="text"
              value={draft.title}
              onChange={update('title')}
              placeholder="用一句话说明要做什么"
              disabled={disabled}
            />
          </label>
          <label className="tk-field">
            <span className="tk-field-label">事项</span>
            <textarea
              rows={2}
              value={draft.items}
              onChange={update('items')}
              placeholder="具体要做的事项，可多行"
              disabled={disabled}
            />
          </label>
          <label className="tk-field">
            <span className="tk-field-label">依据</span>
            <textarea
              rows={2}
              value={draft.basis}
              onChange={update('basis')}
              placeholder="为什么现在做 / 相关背景"
              disabled={disabled}
            />
          </label>
          <label className="tk-field">
            <span className="tk-field-label">待确认</span>
            <textarea
              rows={2}
              value={draft.toConfirm}
              onChange={update('toConfirm')}
              placeholder="需要用户拍板确认的内容"
              disabled={disabled}
            />
          </label>
          <div className="tk-actions">
            <button type="button" className="tk-btn tk-btn-primary" onClick={handleSubmit} disabled={!canSubmit}>
              提交预览
            </button>
            <span className="tk-note">标题必填；提交只进入预览。</span>
          </div>
        </div>
      ) : (
        <div className="tk-preview">
          <div className="tk-preview-title">预览（尚未确认，不产生结果）</div>
          <dl className="tk-kv-list">
            <div>
              <dt>标题</dt>
              <dd>{draft.title || '（未填写）'}</dd>
            </div>
            <div>
              <dt>事项</dt>
              <dd className="tk-pre">{draft.items || '（未填写）'}</dd>
            </div>
            <div>
              <dt>依据</dt>
              <dd className="tk-pre">{draft.basis || '（未填写）'}</dd>
            </div>
            <div>
              <dt>待确认</dt>
              <dd className="tk-pre">{draft.toConfirm || '（未填写）'}</dd>
            </div>
          </dl>
          <div className="tk-actions">
            <button
              type="button"
              className="tk-btn tk-btn-primary"
              onClick={handleConfirm}
              disabled={typeof onConfirm !== 'function' || disabled}
            >
              确认
            </button>
            <button type="button" className="tk-btn tk-btn-warn" onClick={handleReject} disabled={disabled}>
              拒绝
            </button>
            <button type="button" className="tk-btn" onClick={handleCancel} disabled={disabled}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
