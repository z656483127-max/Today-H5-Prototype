'use client';

// =====================================================================
// TaskCard —— Tomorrow 批次A 组件之一：任务卡片（纯 UI，不接 API）。
//
// 契约注释（冻结 DTO 批次A）：
//  - 双轴：executionStatus（queued|running|succeeded|failed|needs_reconciliation）
//    仅 worker 写；disposition（pending|done|deferred）仅用户写；互不覆盖。
//  - lease_token：每次认领独立随机（fencing 依据）；worker_id 仅诊断展示；
//    attempt 为尝试计数。
//  - checkpoint_json {version:1, step:…}：接管时保留不清空。
//  - 处置操作仅触发 onDispositionChange 回调，组件不改任何状态。
//
// Props 契约：
//  - task: {id, title?, summary?, executionStatus, disposition, attempt,
//           workerId?, leaseToken?, checkpointJson?, updatedAt?} | null
//  - status: 'ready' | 'loading' | 'error' | 'empty'（默认 'ready'）
//  - error: {object:'error', code, message} | null
//  - onDispositionChange(taskId, nextDisposition) —— 用户处置回调（UI-only）
//  - showDiagnostics: boolean —— worker_id / lease_token / checkpoint 仅诊断展示
//  - readOnly: boolean —— 禁用处置按钮
// =====================================================================
import './styles.css';

const ES_LABEL = {
  queued: '排队中',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  needs_reconciliation: '需对账',
};
const DIS_LABEL = { pending: '待处置', done: '完成', deferred: '稍后' };
const DIS_ORDER = ['pending', 'done', 'deferred'];
const DIS_TONE = { pending: 'tk-dis-pending', done: 'tk-dis-done', deferred: 'tk-dis-deferred' };

function maskToken(token) {
  if (!token) return '（未提供）';
  if (token.length <= 10) return token;
  return `${token.slice(0, 8)}…${token.slice(-4)}`;
}

export default function TaskCard({
  task = null,
  status = 'ready',
  error = null,
  onDispositionChange = null,
  showDiagnostics = false,
  readOnly = false,
}) {
  if (status === 'loading') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-loading">任务加载中…（loading 态，无网络请求）</div>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-error">
          <b>任务读取失败</b>
          <span className="tk-code">object: {error?.object ?? 'error'} · code: {error?.code ?? 'unknown'}</span>
          <span>{error?.message ?? '未知错误'}</span>
        </div>
      </div>
    );
  }
  if (status === 'empty' || !task) {
    return (
      <div className="tk-frame">
        <div className="tk-state tk-empty">暂无任务（空态，不编造内容）</div>
      </div>
    );
  }

  const es = task.executionStatus ?? 'queued';
  const dis = task.disposition ?? 'pending';

  return (
    <div className="tk-frame">
      <header className="tk-head">
        <b>{task.title || `任务 ${task.id ?? ''}`}</b>
        <span className="tk-note">id: {task.id ?? '（未提供）'}</span>
      </header>

      {/* 双轴同显：执行状态（worker 写） × 处置（用户写），互不覆盖 */}
      <div className="tk-axes">
        <div className="tk-axis">
          <span className="tk-axis-label">执行状态（executionStatus · worker 写）</span>
          <span className={`tk-badge tk-es-${es}`}>{ES_LABEL[es] ?? es}</span>
        </div>
        <div className="tk-axis">
          <span className="tk-axis-label">处置（disposition · 用户写）</span>
          <span className={`tk-badge ${DIS_TONE[dis] ?? 'tk-dis-pending'}`}>{DIS_LABEL[dis] ?? dis}</span>
        </div>
      </div>

      {task.summary ? <p className="tk-summary">{task.summary}</p> : null}

      {es === 'needs_reconciliation' ? (
        <p className="tk-warn-line">
          执行状态为「需对账」，对应错误码 reconciliation_required：请先对账，再决定处置。
        </p>
      ) : null}

      <div className="tk-meta">
        <span>第 {task.attempt ?? 0} 次尝试</span>
        {task.updatedAt ? <span>更新：{task.updatedAt}</span> : null}
      </div>

      <div className="tk-dis-row">
        <span className="tk-axis-label">用户处置（仅触发回调，不落库）</span>
        <div className="tk-actions">
          {DIS_ORDER.map((d) => (
            <button
              key={d}
              type="button"
              className={`tk-btn tk-btn-mini ${dis === d ? 'tk-on' : ''}`}
              disabled={readOnly || typeof onDispositionChange !== 'function'}
              onClick={() => onDispositionChange(task.id, d)}
            >
              {DIS_LABEL[d]}
            </button>
          ))}
        </div>
      </div>

      {showDiagnostics ? (
        <div className="tk-diag">
          <div className="tk-diag-title">诊断信息（worker_id / lease_token 仅诊断展示）</div>
          <div className="tk-diag-row">
            <span>worker_id（仅诊断）</span>
            <code>{task.workerId ?? '（未提供）'}</code>
          </div>
          <div className="tk-diag-row">
            <span>lease_token（fencing）</span>
            <code>{maskToken(task.leaseToken)}</code>
          </div>
          <div className="tk-diag-row">
            <span>checkpoint_json</span>
            <code>
              {task.checkpointJson
                ? `version: ${task.checkpointJson.version ?? '?'} · step: ${task.checkpointJson.step ?? '?'}`
                : '（未提供）'}
            </code>
          </div>
          <div className="tk-note">checkpoint 在接管时保留不清空。</div>
        </div>
      ) : null}
    </div>
  );
}
