'use client';

// =====================================================================
// dev-components —— Tomorrow 批次A 组件诊断预览页。
// 只展示 components/tomorrow 四个组件与四态切换；不接 API、不读写存储、
// 不改任何 API/store/全局配置/既有页面。所有样例数据均标注「模拟样例」。
// =====================================================================
import { useState } from 'react';
import Composer from '@/components/tomorrow/Composer';
import TaskCard from '@/components/tomorrow/TaskCard';
import FeedCard from '@/components/tomorrow/FeedCard';
import PreferenceCard from '@/components/tomorrow/PreferenceCard';

/* ================= 模拟样例（全部虚构，仅演示字段形态） ================= */

/* 模拟样例：TaskCard —— 双轴（executionStatus 需对账 / disposition 待处置） */
const SAMPLE_TASK_RECONCILE = {
  id: 'task-sim-001',
  title: '示例任务：核对上周日程变更',
  summary: '模拟摘要：日历项与执行记录不一致，等待对账。',
  executionStatus: 'needs_reconciliation',
  disposition: 'pending',
  attempt: 2,
  workerId: 'worker-sim-01', // 仅诊断
  leaseToken: 'lt_sim_8f3a21c9e0d1b2a', // 每次认领独立随机（fencing）
  checkpointJson: { version: 1, step: 'scan' }, // 接管保留不清空
  updatedAt: '2026-11-27T08:00:00Z',
};

/* 模拟样例：TaskCard —— 正常完成（succeeded / done） */
const SAMPLE_TASK_DONE = {
  id: 'task-sim-002',
  title: '示例任务：整理购物清单',
  summary: '模拟摘要：清单已生成。',
  executionStatus: 'succeeded',
  disposition: 'done',
  attempt: 1,
  workerId: 'worker-sim-02',
  leaseToken: 'lt_sim_77c0d2f41e9b',
  checkpointJson: { version: 1, step: 'finalize' },
  updatedAt: '2026-11-27T08:30:00Z',
};

/* 模拟样例：FeedCard —— 有来源 */
const SAMPLE_FEED_WITH_SOURCE = {
  id: 'feed-sim-001',
  decision: 'give_now',
  reason: '模拟理由：与当前目标直接相关，且用户可用时段明确。',
  source: '模拟来源：日程模块 · 11-27 条目',
};

/* 模拟样例：FeedCard —— 缺来源（展示来源空态，不编造） */
const SAMPLE_FEED_NO_SOURCE = {
  id: 'feed-sim-002',
  decision: 'give_brief',
  reason: '模拟理由：信息密度低，仅适合一句话带过。',
  source: null,
};

/* 模拟样例：FeedCard —— 决策四态图例（映射关系展示） */
const DECISION_LEGEND = [
  { value: 'give_now', label: '现在给' },
  { value: 'give_brief', label: '简洁形态' },
  { value: 'later', label: '稍后' },
  { value: 'skip', label: '不给' },
];

/* 模拟样例：PreferenceCard */
const SAMPLE_PREFERENCE = {
  id: 'pref-sim-001',
  label: '示例偏好：早间简报密度',
  summary: '模拟摘要：希望早间内容不超过 6 条，摘要优先。',
  updatedAt: '2026-11-27T07:45:00Z',
};

/* 模拟样例：统一错误结构 {object:'error', code, message}（演示 error 态） */
const SAMPLE_ERROR = {
  object: 'error',
  code: 'lost_lease',
  message: '模拟错误：租约已失效，需重新认领。',
};

/* 模拟样例：Receipt —— 执行前记录 started（仅诊断展示结构） */
const SAMPLE_RECEIPT = {
  id: 'rcpt-sim-001',
  taskId: 'task-sim-001',
  attempt: 2,
  leaseToken: 'lt_sim_8f3a21c9e0d1b2a',
  operationId: 'op-sim-9c1e7d',
  status: 'started',
  resultRef: null,
  error: null,
  at: '2026-11-27T08:00:01Z',
};

/* ================= 契约参考（批次A，非运行数据） ================= */
const CONTRACT_LINES = [
  'RequestContext {actorId, sessionId, requestId}：服务端构造，body 不得授予。',
  'Task 两轴：executionStatus（queued|running|succeeded|failed|needs_reconciliation）由 worker 写；disposition（pending|done|deferred）由用户写；互不覆盖。',
  'lease_token：每次认领独立随机（fencing 依据）；worker_id 仅诊断；attempt 为尝试计数。',
  'checkpoint_json {version:1, step:…}：接管时保留不清空。',
  'Receipt {id, taskId, attempt, leaseToken, operationId, status: started|succeeded|failed|unknown, resultRef, error, at}：执行前先记 started。',
  "错误格式 {object:'error', code, message}；code 枚举：unauthorized / forbidden / not_found / invalid_input / conflict / lost_lease / reconciliation_required / storage_error。",
  'operationId 按业务载荷稳定：同载荷复用，异载荷 conflict。',
];

const STATUS_OPTIONS = ['loading', 'error', 'empty', 'ready'];

function StateSwitch({ value, onChange }) {
  return (
    <div className="tk-state-switch">
      <span>状态切换（演示四态）：</span>
      {STATUS_OPTIONS.map((s) => (
        <button
          key={s}
          type="button"
          className={`tk-btn tk-btn-mini ${value === s ? 'tk-on' : ''}`}
          onClick={() => onChange(s)}
        >
          {s}
        </button>
      ))}
    </div>
  );
}

function MockTag() {
  return <span className="tk-mock">模拟样例</span>;
}

export default function DevComponentsPage() {
  const [states, setStates] = useState({ composer: 'ready', task: 'ready', feed: 'ready', pref: 'ready' });
  const [log, setLog] = useState([]);

  const record = (tag, payload) =>
    setLog((prev) => [...prev.slice(-39), `${new Date().toLocaleTimeString()} ${tag} ${JSON.stringify(payload)}`]);
  const setOne = (key) => (value) => setStates((s) => ({ ...s, [key]: value }));

  return (
    <main className="tk-page">
      <header className="tk-head">
        <h1>dev-components · Tomorrow 批次A 组件诊断预览</h1>
        <MockTag />
        <p className="tk-note">
          本页为诊断预览：只展示四组件与四态切换，不接 API、不读写存储；全部样例数据均标注「模拟样例」。
        </p>
      </header>

      {/* 1. Composer */}
      <section className="tk-section">
        <div className="tk-section-title">
          <h2>1. Composer（撰写：输入 → 提交预览 → 确认/拒绝/取消）</h2>
          <MockTag />
          <StateSwitch value={states.composer} onChange={setOne('composer')} />
        </div>
        <Composer
          status={states.composer}
          error={SAMPLE_ERROR}
          onSubmit={(d) => record('Composer.onSubmit(仅预览):', d)}
          onConfirm={(d) => record('Composer.onConfirm(宿主产生结果):', d)}
          onReject={(d) => record('Composer.onReject:', d)}
          onCancel={() => record('Composer.onCancel:', {})}
        />
      </section>

      {/* 2. TaskCard */}
      <section className="tk-section">
        <div className="tk-section-title">
          <h2>2. TaskCard（executionStatus × disposition 双轴同显）</h2>
          <MockTag />
          <StateSwitch value={states.task} onChange={setOne('task')} />
        </div>
        <div className="tk-grid2">
          <TaskCard
            task={SAMPLE_TASK_RECONCILE}
            status={states.task}
            error={SAMPLE_ERROR}
            showDiagnostics
            onDispositionChange={(taskId, next) => record('TaskCard.onDispositionChange:', { taskId, next })}
          />
          <TaskCard
            task={SAMPLE_TASK_DONE}
            status={states.task}
            error={SAMPLE_ERROR}
            showDiagnostics={false}
          />
        </div>
      </section>

      {/* 3. FeedCard */}
      <section className="tk-section">
        <div className="tk-section-title">
          <h2>3. FeedCard（决策四态 + 判断理由 + 来源；缺来源显示空态）</h2>
          <MockTag />
          <StateSwitch value={states.feed} onChange={setOne('feed')} />
        </div>
        <div className="tk-actions">
          <span className="tk-axis-label">决策四态映射（模拟样例）：</span>
          {DECISION_LEGEND.map((d) => (
            <span key={d.value} className={`tk-badge tk-dec-${d.value}`}>
              {d.label}（{d.value}）
            </span>
          ))}
        </div>
        <div className="tk-grid2">
          <FeedCard
            feed={SAMPLE_FEED_WITH_SOURCE}
            status={states.feed}
            error={SAMPLE_ERROR}
            onAction={(a) => record('FeedCard.onAction:', { action: a })}
          />
          <FeedCard feed={SAMPLE_FEED_NO_SOURCE} status={states.feed} error={SAMPLE_ERROR} />
        </div>
      </section>

      {/* 4. PreferenceCard */}
      <section className="tk-section">
        <div className="tk-section-title">
          <h2>4. PreferenceCard（查看 / 修改 / 删除 仅触发回调）</h2>
          <MockTag />
          <StateSwitch value={states.pref} onChange={setOne('pref')} />
        </div>
        <PreferenceCard
          preference={SAMPLE_PREFERENCE}
          status={states.pref}
          error={SAMPLE_ERROR}
          onView={(p) => record('PreferenceCard.onView:', { id: p.id })}
          onModify={(p) => record('PreferenceCard.onModify:', { id: p.id })}
          onDelete={(p) => record('PreferenceCard.onDelete:', { id: p.id })}
        />
      </section>

      {/* 5. 契约参考 + Receipt 结构（仅诊断展示） */}
      <section className="tk-section">
        <div className="tk-section-title">
          <h2>5. 契约参考（批次A）与 Receipt 结构</h2>
          <MockTag />
        </div>
        <div className="tk-contract">
          <ul>
            {CONTRACT_LINES.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
        <pre className="tk-pre-block">{`/* 模拟样例：Receipt（执行前记 started） */\n${JSON.stringify(SAMPLE_RECEIPT, null, 2)}`}</pre>
      </section>

      {/* 6. 回调日志（仅 UI 事件，不落地存储） */}
      <section className="tk-section">
        <div className="tk-section-title">
          <h2>6. 回调日志（仅 UI 事件，不落地存储）</h2>
        </div>
        <div className="tk-log">
          {log.length === 0 ? <div>（尚无回调触发）</div> : log.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      </section>
    </main>
  );
}
