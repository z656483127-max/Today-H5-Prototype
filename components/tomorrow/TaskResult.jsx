'use client';

import styles from './TaskResult.module.css';
import { normalizeTaskResult } from './taskResultData';

// TaskResult —— Tomorrow 任务成果展示（纯 UI，不接 API）。
// 展示 plan 任务成果：执行/处置两轴、成果事项、待确认、证据来源、taskId·runId 关联。
// 加固（本批）：移动端适配 + 长文本换行 + 缺项/异常数据防崩溃；局部样式，不依赖未定义全局类。
// Props 不变：
//   - result: { title?, items?, evidence?, uncertainties?, sourceText?, runId? } | null（可含异常数据）
//   - taskId: string
//   - executionStatus: string (queued|running|succeeded|failed|needs_reconciliation)
//   - disposition: string (pending|done|deferred)

const ES_LABEL = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', needs_reconciliation: '需对账' };
const DIS_LABEL = { pending: '待处置', done: '完成', deferred: '稍后' };

export default function TaskResult({ result = null, taskId = '', executionStatus = null, disposition = null, progress = null }) {
  const data = normalizeTaskResult(result);
  const safeTaskId = typeof taskId === 'string' && taskId ? taskId : '（无）';
  const esText = typeof executionStatus === 'string' ? executionStatus : '';
  const disText = typeof disposition === 'string' ? disposition : '';

  return (
    <div className={styles.result}>
      <div className={styles.head}>
        <span className={styles.label}>执行状态</span>
        <span className={styles.pill}>{ES_LABEL[esText] || esText || '未知'}</span>
        <span className={styles.label}>整理执行进度</span>
        <span className={styles.pill}>{Number.isFinite(progress) && progress >= 0 && progress <= 100 ? progress + '%' : '暂无记录'}</span>
        <span className={styles.label}>处置状态</span>
        <span className={styles.pill}>{DIS_LABEL[disText] || disText || '待处置'}</span>
      </div>

      {!data ? (
        <div className={styles.section}>
          <div className={styles.label}>成果</div>
          <div className={styles.empty}>无成果数据（规则版，未生成或未执行成功）</div>
        </div>
      ) : (
        <>
          <div className={styles.section}>
            <div className={styles.label}>成果事项（{data.items.length} 项）</div>
            {data.items.length === 0 ? (
              <div className={styles.empty}>无成果事项（未生成或数据异常）</div>
            ) : (
              <ul className={styles.items}>
                {data.items.map((it, i) => (
                  <li key={i} className={styles.item}>
                    <div className={styles.itemWhat}>{it.what}</div>
                    <div className={styles.itemMeta}>
                      {it.when ? (
                        <span className={styles.pill}>{it.when}</span>
                      ) : (
                        <span className={styles.pillWarn}>时间待确认</span>
                      )}
                      {it.confirmNeeded ? <span className={styles.pillWarn}>待确认</span> : null}
                    </div>
                    {it.sourceQuote ? <div className={styles.quote}>原文：{it.sourceQuote}</div> : null}
                    {it.note ? <div className={styles.note}>{it.note}</div> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={styles.section}>
            <div className={styles.label}>待确认（{data.uncertainties.length} 项）</div>
            {data.uncertainties.length === 0 ? (
              <div className={styles.empty}>
                {data.uncertaintiesRecorded ? '未记录待确认项；不代表内容已核实' : '未记录待确认信息'}
              </div>
            ) : (
              <ul className={styles.uncertainList}>
                {data.uncertainties.map((u, i) => <li key={i}>{u}</li>)}
              </ul>
            )}
          </div>

          <div className={styles.section}>
            <div className={styles.label}>证据来源</div>
            {data.sourceText ? (
              <div className={styles.quoteBlock}>
                <div className={styles.quote}>原文依据：{data.sourceText}</div>
                {data.quotes.length ? <div className={styles.quote}>片段：{data.quotes.join('；')}</div> : null}
              </div>
            ) : (
              <div className={styles.empty}>无证据来源（缺原文依据，未编造）</div>
            )}
          </div>
        </>
      )}

      <div className={styles.section}>
        <div className={styles.label}>对象关联</div>
        <div className={styles.links}>
          <span className={styles.mono}>taskId：{safeTaskId}</span>
          <span className={styles.mono}>runId：{data && data.runId ? data.runId : '（无 —— 非 Run 链或旧数据）'}</span>
        </div>
      </div>
    </div>
  );
}
