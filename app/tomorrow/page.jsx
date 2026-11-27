"use client";

// Tomorrow 产品入口（主工程）：输入→预览→确认/拒绝→真实本地任务→成果→完成/稍后→刷新恢复。
// 组件复用 components/tomorrow/*（子A 产出）；今日/偏好两区本批为组件占位（批次B 接线）。
import { useEffect, useState } from "react";
import Composer from "@/components/tomorrow/Composer";
import TaskCard from "@/components/tomorrow/TaskCard";
import FeedCard from "@/components/tomorrow/FeedCard";
import PreferenceCard from "@/components/tomorrow/PreferenceCard";
import "@/components/tomorrow/styles.css";

async function sha16(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

const SAMPLE = "明天上午整理项目方案，下午联系供应商确认报价，晚上复盘本周进度。帮我整理成行动清单。";

export default function TomorrowEntry() {
  const [token, setToken] = useState("");
  const [sessionState, setSessionState] = useState("loading");
  const [sessionError, setSessionError] = useState(null);

  const [composerStatus, setComposerStatus] = useState("ready");
  const [composerError, setComposerError] = useState(null);
  const [draft, setDraft] = useState(null); // 服务端预览
  const [draftText, setDraftText] = useState("");
  const [draftRun,setDraftRun]=useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  const [tasks, setTasks] = useState([]);
  const [feed, setFeed] = useState({ items: [], status: "loading", error: null });
  const [prefs, setPrefs] = useState({ items: [], status: "loading", error: null });
  const [prefEdit, setPrefEdit] = useState(null);
  const [prefNew, setPrefNew] = useState("");
  const [tasksStatus, setTasksStatus] = useState("loading");
  const [tasksError, setTasksError] = useState(null);


  const ensureSession = async () => {
    setSessionState("loading"); setSessionError(null);
    try {
      const r = await fetch("/api/tomorrow/session", { method: "POST", cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.token) { setToken(j.token); setSessionState("ready"); }
      else { setSessionState("required"); setSessionError(j.message || ("需演示会话（" + r.status + "）")); }
    } catch (e) { setSessionState("required"); setSessionError("网络错误：" + String(e)); }
  };

  const loadFeed = async (tk) => {
    const t = tk || token;
    if (!t) return;
    setFeed({ items: [], status: "loading", error: null });
    try {
      const r = await fetch("/api/tomorrow/feed", { headers: { "x-p5-session": t }, cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.ok) setFeed({ items: j.items || [], status: "ready", error: null });
      else setFeed({ items: [], status: "error", error: { object: "error", code: j.code, message: j.message || ("读取失败（" + r.status + "）") } });
    } catch (e) { setFeed({ items: [], status: "error", error: { object: "error", code: "network", message: String(e) } }); }
  };

  const loadPrefs = async (tk) => {
    const t = tk || token;
    if (!t) return;
    setPrefs({ items: [], status: "loading", error: null });
    try {
      const r = await fetch("/api/tomorrow/preferences", { headers: { "x-p5-session": t }, cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.ok) setPrefs({ items: j.items || [], status: "ready", error: null });
      else setPrefs({ items: [], status: "error", error: { object: "error", code: j.code, message: j.message || ("读取失败（" + r.status + "）") } });
    } catch (e) { setPrefs({ items: [], status: "error", error: { object: "error", code: "network", message: String(e) } }); }
  };

  const savePref = async (id, text) => {
    if (busy || !token) return;
    setBusy(true);
    try {
      const r = await fetch("/api/tomorrow/preferences", { method: "POST", headers: { "content-type": "application/json", "x-p5-session": token }, body: JSON.stringify(id ? { id, text } : { text }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setPrefs((p) => ({ ...p, error: { object: "error", code: j.code, message: j.message || ("保存失败（" + r.status + "）") } }));
      setPrefEdit(null); setPrefNew("");
      await loadPrefs(); await loadFeed();
    } catch (e) { setPrefs((p) => ({ ...p, error: { object: "error", code: "network", message: String(e) } })); }
    finally { setBusy(false); }
  };

  const delPref = async (id) => {
    if (busy || !token) return;
    setBusy(true);
    try {
      const r = await fetch("/api/tomorrow/preferences/" + encodeURIComponent(id), { method: "DELETE", headers: { "x-p5-session": token } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setPrefs((p) => ({ ...p, error: { object: "error", code: j.code, message: j.message || ("删除失败（" + r.status + "）") } }));
      await loadPrefs(); await loadFeed();
    } catch (e) { setPrefs((p) => ({ ...p, error: { object: "error", code: "network", message: String(e) } })); }
    finally { setBusy(false); }
  };

  const loadTasks = async (tk) => {
    const t = tk || token;
    if (!t) return;
    setTasksStatus("loading");
    try {
      const r = await fetch("/api/tomorrow/tasks?limit=50", { headers: { "x-p5-session": t }, cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { setTasks(j.items || []); setTasksStatus("ready"); setTasksError(null); }
      else { setTasksStatus("error"); setTasksError({ object: "error", code: j.code, message: j.message || ("读取失败（" + r.status + "）") }); }
    } catch (e) { setTasksStatus("error"); setTasksError({ object: "error", code: "network", message: String(e) }); }
  };

  useEffect(() => { ensureSession(); }, []);
  useEffect(() => { if (token) { loadTasks(token); loadFeed(token); loadPrefs(token); } }, [token]);

  const composeText = (d) => [d.title, d.items, d.basis].filter((x) => x && String(x).trim()).join("。");

  const genPreview = async (d) => {
    const text = composeText(d);
    if (!text.trim()) { setComposerStatus("error"); setComposerError({ object: "error", code: "invalid_input", message: "请先填写标题或事项" }); return; }
    setComposerStatus("loading"); setComposerError(null); setDraft(null); setNote(null);
    try {
      const r = await fetch("/api/tomorrow/plan", { method: "POST", headers: { "content-type": "application/json", "x-p5-session": token }, body: JSON.stringify({ text, operationId:"plan-"+crypto.randomUUID() }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.draft) { setDraft(j.draft); setDraftRun({runId:j.runId,operationId:j.operationId,draftVersion:j.draftVersion,mode:j.mode}); setDraftText(text); setComposerStatus("ready"); }
      else { setComposerStatus("error"); setComposerError({ object: "error", code: j.code, message: j.message || ("生成失败（" + r.status + "）") }); }
    } catch (e) { setComposerStatus("error"); setComposerError({ object: "error", code: "network", message: String(e) }); }
  };

  const decidePlan = async (decision) => {
    if (!draft || !token || busy) return;
    setBusy(true); setNote(null);
    try {
      const r = await fetch("/api/tomorrow/plan/confirm", { method: "POST", headers: { "content-type": "application/json", "x-p5-session": token }, body: JSON.stringify({ text: draftText, operationId: draftRun?.operationId, runId:draftRun?.runId, draftVersion:draftRun?.draftVersion, decision }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && decision === "rejected") { setNote("已拒绝：未创建任务。"); setDraft(null); setDraftText(""); }
      else if (r.ok && j.taskId) { setNote("已保存并执行：任务 " + j.taskId + (j.duplicate ? "（重复提交，同一任务）" : "")); setDraft(null); setDraftText(""); }
      else if (r.status === 401) { setSessionState("required"); setSessionError("会话失效，请重试"); }
      else setNote("失败（" + r.status + "）：" + (j.message || "未知"));
      await loadTasks();
    } catch (e) { setNote("网络错误：" + String(e)); }
    finally { setBusy(false); }
  };

  const disposition = async (taskId, action) => {
    if (busy) return;
    setBusy(true); setTasksError(null);
    try {
      const r = await fetch("/api/tomorrow/tasks/" + encodeURIComponent(taskId), { method: "POST", headers: { "content-type": "application/json", "x-p5-session": token }, body: JSON.stringify({ action }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setTasksError({ object: "error", code: j.code, message: j.message || ("处置失败（" + r.status + "）") });
      await loadTasks();
    } catch (e) { setTasksError({ object: "error", code: "network", message: String(e) }); }
    finally { setBusy(false); }
  };

  const taskToProps = (t) => ({
    id: t.id,
    title: t.name,
    summary: t.result && t.result.title ? t.result.title : (t.description || "").slice(0, 80),
    executionStatus: t.status || "queued",
    disposition: t.disposition || "pending",
    attempt: t.attempt || 0,
    workerId: t.workerId,
    leaseToken: t.leaseToken,
    checkpointJson: t.checkpoint,
    updatedAt: t.createdAt,
  });

  return (
    <main className="wrap">
      <header className="head">
        <h1>Tomorrow · 产品原型</h1>
        <p className="sub">输入→预览→确认/拒绝→真实本地任务→成果→完成/稍后→刷新恢复</p>
      </header>
      <section className="badges" aria-label="模式标识">
        <span className="badge rule">{draftRun?.mode==='fake'?'假供应商演练（非真实模型）':'规则演示 / 非真实模型'}</span>
        <span className="badge off">真实模型：未接入</span>
        <span className="badge off">观察/外部动作：关闭</span>
      </section>

      {sessionState !== "ready" && (
        <section className="card">
          <h2>演示会话</h2>
          {sessionState === "loading" && <p className="hint">正在建立演示会话…</p>}
          {sessionState === "required" && (
            <div className="err">
              <p>{sessionError}</p>
              <button className="btn" onClick={ensureSession}>重试建立会话</button>
            </div>
          )}
        </section>
      )}

      <section className="card">
        <h2>① 输入与整理</h2>
        <p className="hint">
          示例（合成，不含个人数据）：
          <button className="link" onClick={() => genPreview({ title: SAMPLE })}>一键填入示例并预览</button>
        </p>
        <Composer
          status={composerStatus}
          error={composerError}
          disabled={sessionState !== "ready" || busy}
          onSubmit={genPreview}
          onConfirm={(d) => decidePlan("approved")}
          onReject={() => decidePlan("rejected")}
          onCancel={() => { setDraft(null); setDraftText(""); setComposerStatus("ready"); }}
        />
        {draft && (
          <div className="card muted" style={{ marginTop: 12 }}>
            <h2>整理预览（草案已存，任务未创建）</h2>
            <p className="hint">标题：{draft.title} · 生成方式：{draft.modeLabel}</p>
            <ul className="items">
              {draft.items.map((it, idx) => (
                <li key={idx}>
                  <strong>{it.what}</strong>
                  <span className="tag when">{it.when || "时间待确认"}</span>
                  {it.confirmNeeded && <span className="tag warn">待确认</span>}
                  <div className="quote">依据原文：{it.sourceQuote}</div>
                </li>
              ))}
            </ul>
            {draft.uncertainties.length > 0 && (
              <div className="uncertain"><strong>待确认：</strong><ul>{draft.uncertainties.map((u, i) => <li key={i}>{u}</li>)}</ul></div>
            )}
            <div className="row">
              <button className="btn" onClick={() => decidePlan("approved")} disabled={busy}>确认保存并执行</button>
              <button className="btn danger" onClick={() => decidePlan("rejected")} disabled={busy}>拒绝（不保存）</button>
            </div>
          </div>
        )}
        {note && <p className="ok" style={{ marginTop: 8 }}>{note}</p>}
      </section>

      <section className="card">
        <h2>② 任务与成果（同一权威记录）</h2>
        {tasksStatus === "loading" && <p className="hint">读取任务…</p>}
        {tasksStatus === "error" && (
          <div className="err"><p>{tasksError?.message || "读取失败"}</p><button className="btn ghost" onClick={() => loadTasks()}>重试</button></div>
        )}
        {tasksStatus === "ready" && tasks.length === 0 && <p className="hint">暂无任务。确认保存后出现在这里。</p>}
        {tasks.map((t) => (
          <div key={t.id}>
            <TaskCard
              task={taskToProps(t)}
              status="ready"
              readOnly={busy || sessionState !== "ready"}
              onDispositionChange={(taskId, next) => disposition(taskId, next === "pending" ? "restore" : next === "done" ? "complete" : "defer")}
            />
            {t.result && Array.isArray(t.result.items) && t.result.items.length > 0 && (
              <div className="quote" style={{ marginLeft: 12 }}>成果事项：{t.result.items.map((i) => i.what).join(" / ")}</div>
            )}
            {t.result && t.result.uncertainties && t.result.uncertainties.length > 0 && (
              <div className="quote" style={{ marginLeft: 12 }}>待确认：{t.result.uncertainties.join("；")}</div>
            )}
          </div>
        ))}
      </section>

      <section className="card">
        <h2>③ 今日卡片（真实任务成果 · OWN 规则版四态）</h2>
        {feed.status === "loading" && <p className="hint">读取今日卡片…</p>}
        {feed.status === "error" && (
          <div className="err"><p>{feed.error?.message || "读取失败"}</p><button className="btn ghost" onClick={() => loadFeed()}>重试</button></div>
        )}
        {feed.status === "ready" && feed.items.length === 0 && <FeedCard feed={null} status="empty" />}
        {feed.status === "ready" && feed.items.map((f) => (
          <div key={f.id} style={{ marginBottom: 8 }}>
            <FeedCard feed={{ id: f.id, decision: f.decision, reason: f.reason, source: f.source, title: f.title }} status="ready" />
            <p className="hint" style={{ marginLeft: 12 }}>任务ID：{f.id} · 执行：{f.executionStatus} · 处置：{f.disposition}</p>
          </div>
        ))}
        <p className="hint">决策为 OWN 规则版（非 user_state 判断）：已保存未完成=现在给 · 已完成=简洁形态 · 稍后=延后 · 执行未成功=不给。来源=原文依据。</p>
      </section>

      <section className="card">
        <h2>④ 显式偏好（真实持久化 · 查看/修改/删除）</h2>
        {prefs.status === "loading" && <p className="hint">读取偏好…</p>}
        {prefs.status === "error" && (
          <div className="err"><p>{prefs.error?.message || "读取失败"}</p><button className="btn ghost" onClick={() => loadPrefs()}>重试</button></div>
        )}
        {prefs.status === "ready" && prefs.items.length === 0 && <PreferenceCard preference={null} status="empty" />}
        {prefs.status === "ready" && prefs.items.map((pf) => (
          <div key={pf.id} style={{ marginBottom: 8 }}>
            <PreferenceCard
              preference={{ id: pf.id, label: pf.text, summary: "更新：" + pf.updatedAt, updatedAt: pf.updatedAt }}
              status="ready"
              readOnly={busy}
              onModify={(p) => setPrefEdit({ id: p.id, text: pf.text })}
              onDelete={(p) => delPref(p.id)}
            />
            {prefEdit && prefEdit.id === pf.id && (
              <div className="row">
                <input value={prefEdit.text} onChange={(e) => setPrefEdit({ id: pf.id, text: e.target.value })} placeholder="修改偏好文本" />
                <button className="btn" disabled={busy} onClick={() => savePref(pf.id, prefEdit.text)}>保存修改</button>
                <button className="btn ghost" disabled={busy} onClick={() => setPrefEdit(null)}>取消</button>
              </div>
            )}
          </div>
        ))}
        <div className="row">
          <input value={prefNew} onChange={(e) => setPrefNew(e.target.value)} placeholder="新增偏好，例如：默认简洁呈现" />
          <button className="btn" disabled={busy || !prefNew.trim()} onClick={() => savePref(null, prefNew)}>新增偏好</button>
        </div>
        <p className="hint">生效规则（OWN）：偏好含「简洁」→ 今日卡片从「现在给」降级为「简洁形态」；删除后恢复。保存/删除后今日卡片立即重读。</p>
      </section>

      <footer className="hint">
        数据隔离：只写本仓库主库（任务表）；规则输出不等于真实 AI；本地保存不等于外部动作已完成。
      </footer>
    </main>
  );
}
