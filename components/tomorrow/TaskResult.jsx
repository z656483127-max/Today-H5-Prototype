'use client';

// TaskResult —— Tomorrow 任务成果展示（纯 UI，不接 API）。
// 展示 plan 任务成果：执行/处置两轴、成果事项、待确认、证据来源、taskId·runId 关联。
// 缺项如实展示，不生成假结果、不编造来源。
//
// Props:
//   - result: { title?, items?, evidence?, uncertainties?, sourceText?, runId?, mode?, modeLabel? } | null
//   - taskId: string
//   - executionStatus: string (queued|running|succeeded|failed|needs_reconciliation)
//   - disposition: string (pending|done|deferred)

const ES_LABEL = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', needs_reconciliation: '需对账' };
const DIS_LABEL = { pending: '待处置', done: '完成', deferred: '稍后' };

export default function TaskResult({ result = null, taskId = '', executionStatus = null, disposition = null }) {
  const items = (result && Array.isArray(result.items)) ? result.items : [];
  const uncertainties = (result && Array.isArray(result.uncertainties)) ? result.uncertainties : [];
  const evidence = (result && result.evidence) || {};
  const sourceText = (result && result.sourceText) || evidence.sourceText || '';
  const quotes = (evidence && Array.isArray(evidence.quotes)) ? evidence.quotes : [];
  const runId = (result && result.runId) || null;

  return (
    <div style={{ marginTop: 12 }}>
      <div className="card-top">
        <span className="footnote">执行状态</span>
        <span className="tag">{ES_LABEL[executionStatus] || executionStatus || '未知'}</span>
        <span className="footnote" style={{ marginLeft: 12 }}>处置状态</span>
        <span className="tag">{DIS_LABEL[disposition] || disposition || '待处置'}</span>
      </div>

      <div style={{ marginTop: 12 }}>
        <div className="footnote">成果事项（{items.length} 项）</div>
        {items.length === 0 ? (
          <div className="small" style={{ marginTop: 4 }}>无成果数据（规则版，未生成或未执行成功）</div>
        ) : (
          <div className="list-wrap" style={{ marginTop: 4 }}>
            {items.map((it, i) => (
              <div className="row-item" key={i} style={{ display: 'block' }}>
                <div className="row-main">
                  <div className="row-title">{it.what}</div>
                  <div className="small">
                    {it.when ? <span className="tag when">{it.when}</span> : <span className="tag">时间待确认</span>}
                    {it.confirmNeeded ? <span className="tag" style={{ marginLeft: 6 }}>待确认</span> : null}
                  </div>
                  {it.sourceQuote ? <div className="quote" style={{ marginTop: 4 }}>原文：{it.sourceQuote}</div> : null}
                  {it.note ? <div className="small" style={{ marginTop: 4 }}>{it.note}</div> : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ marginTop: 12 }}>
        <div className="footnote">待确认（{uncertainties.length} 项）</div>
        {uncertainties.length === 0 ? (
          <div className="small" style={{ marginTop: 4 }}>{Array.isArray(result?.uncertainties) ? '未记录待确认项；不代表内容已核实' : '未记录待确认信息'}</div>
        ) : (
          <div className="uncertain" style={{ marginTop: 4 }}>
            <ul>{uncertainties.map((u, i) => <li key={i}>{u}</li>)}</ul>
          </div>
        )}
      </div>

      <div style={{ marginTop: 12 }}>
        <div className="footnote">证据来源</div>
        {sourceText ? (
          <div className="quote" style={{ marginTop: 4 }}>
            原文依据：{sourceText}
            {quotes.length ? <div style={{ marginTop: 4 }}>片段：{quotes.join('；')}</div> : null}
          </div>
        ) : (
          <div className="small" style={{ marginTop: 4 }}>无证据来源（缺原文依据，未编造）</div>
        )}
      </div>

      <div style={{ marginTop: 12 }}>
        <div className="footnote">对象关联</div>
        <div className="small" style={{ marginTop: 4 }}>
          taskId：{taskId || '（无）'}
          <span style={{ marginLeft: 12 }}>runId：{runId || '（无 —— 非 Run 链或旧数据）'}</span>
        </div>
      </div>
    </div>
  );
}
