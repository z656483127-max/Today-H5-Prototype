'use client';

// =====================================================================
// PreferenceCard —— Tomorrow 批次A 组件之一：偏好卡片（纯 UI，不接 API）。
//
// 契约注释：
//  - 查看 / 修改 / 删除 三种操作只触发回调（onView / onModify / onDelete），
//    本组件不实现任何持久化。
//
// Props 契约：
//  - preference: {id?, label?, summary?, updatedAt?} | null
//  - status: 'ready' | 'loading' | 'error' | 'empty'（默认 'ready'）
//  - error: {object:'error', code, message} | null
//  - onView(preference)   —— 查看回调
//  - onModify(preference) —— 修改回调
//  - onDelete(preference) —— 删除回调
//  - readOnly: boolean —— 禁用三个操作按钮
// =====================================================================
import './styles.css';

export default function PreferenceCard({
  preference = null,
  status = 'ready',
  error = null,
  onView = null,
  onModify = null,
  onDelete = null,
  readOnly = false,
}) {
  if (status === 'loading') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-loading">偏好加载中…（loading 态，无网络请求）</div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-error">
          <b>偏好读取失败</b>
          <span className="tk-code">object: {error?.object ?? 'error'} · code: {error?.code ?? 'unknown'}</span>
          <span>{error?.message ?? '未知错误'}</span>
        </div>
      </div>
    );
  }
  if (status === 'empty' || !preference) {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-empty">暂无偏好（空态，不编造内容）</div>
      </div>
    );
  }

  return (
    <div className="tk-frame">
      <header className="tk-head">
        <b>{preference.label || preference.id || '偏好'}</b>
        {preference.id ? <span className="tk-note">id: {preference.id}</span> : null}
      </header>

      {preference.summary ? <p className="tk-summary">{preference.summary}</p> : null}
      {preference.updatedAt ? (
        <div className="tk-meta">
          <span>更新：{preference.updatedAt}</span>
        </div>
      ) : null}

      <div className="tk-actions">
        <button
          type="button"
          className="tk-btn"
          disabled={readOnly || typeof onView !== 'function'}
          onClick={() => onView(preference)}
        >
          查看
        </button>
        <button
          type="button"
          className="tk-btn"
          disabled={readOnly || typeof onModify !== 'function'}
          onClick={() => onModify(preference)}
        >
          修改
        </button>
        <button
          type="button"
          className="tk-btn tk-btn-danger"
          disabled={readOnly || typeof onDelete !== 'function'}
          onClick={() => onDelete(preference)}
        >
          删除
        </button>
      </div>
      <div className="tk-note">操作仅触发回调，不实现持久化。</div>
    </div>
  );
}
