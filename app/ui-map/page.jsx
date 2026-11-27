"use client";

// UI 地图（梳理整合）：主工程全部页面 + 验证仓 DEMO 入口。数据源与状态如实标注。
const MAIN = [
  { path: "/today", name: "今日", src: "fixture 数据（原型）", status: "可打开" },
  { path: "/tasks", name: "任务列表", src: "主库 tasks（真实读回）", status: "可打开" },
  { path: "/tasks/demo", name: "任务详情样例", src: "主库 tasks", status: "可打开（[taskId] 需真实 id）" },
  { path: "/diaries", name: "日记", src: "fixture", status: "可打开" },
  { path: "/memory", name: "记忆", src: "原型 memory 模块", status: "可打开" },
  { path: "/health", name: "健康概览", src: "fixture", status: "可打开" },
  { path: "/health/reports", name: "健康报告", src: "静态占位", status: "可打开" },
  { path: "/health/signals", name: "健康信号", src: "静态占位", status: "可打开" },
  { path: "/files", name: "文件", src: "fixture", status: "可打开" },
  { path: "/browser", name: "浏览器", src: "fixture 会话", status: "可打开" },
  { path: "/routines", name: "例程", src: "fixture", status: "可打开" },
  { path: "/calendar", name: "日历", src: "静态占位", status: "可打开" },
  { path: "/demo", name: "演示数据", src: "demo/localStorage", status: "可打开（演示）" },
  { path: "/profile", name: "我的", src: "demo/localStorage", status: "可打开（演示）" },
  { path: "/settings", name: "设置", src: "静态/设置", status: "可打开" },
  { path: "/settings/general", name: "设置·通用", src: "静态", status: "可打开" },
  { path: "/settings/model", name: "设置·模型", src: "/api/pricing/status + modelStatus", status: "可打开（实际模式）" },
  { path: "/settings/skills", name: "设置·技能", src: "/api/skills", status: "可打开" },
  { path: "/settings/channels", name: "设置·渠道", src: "/api/channels", status: "可打开" },
  { path: "/settings/connectors", name: "设置·连接器", src: "/api/connectors", status: "可打开" },
  { path: "/settings/devices", name: "设置·设备", src: "/api/devices", status: "可打开" },
  { path: "/settings/subscription", name: "设置·订阅", src: "/api/pricing/status", status: "可打开" },
  { path: "/p5", name: "判断层控制台（诊断）", src: "P5 隔离库（真实闭环）", status: "可打开（会话按演示开关）" },
  { path: "/onboarding", name: "引导", src: "demo/localStorage", status: "可打开（演示）" },
];

const DEMO = [
  { path: "http://127.0.0.1:3100/tomorrow", name: "Tomorrow 产品原型入口（验证仓）", src: "隔离演示库 .data（真实保存/处置/刷新读回）", status: "D0-D2 已交（规则演示 + 完成/稍后/恢复）" },
];

export default function UiMap() {
  return (
    <main className="wrap">
      <header className="head">
        <h1>H5 UI 地图</h1>
        <p className="sub">主工程（3000）+ 验证仓 DEMO（3100）。数据源与状态如实标注；fixture=演示数据，主库/P5=真实读写。</p>
      </header>
      <section className="card">
        <h2>Tomorrow 产品原型（验证仓 3100）</h2>
        <ul className="tasks">
          {DEMO.map((p) => (
            <li key={p.path}>
              <a className="link" href={p.path} target="_blank" rel="noreferrer">{p.name}</a>
              <span className="hint"> · {p.src} · {p.status}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h2>主工程页面（3000，Today 复刻参考 + 判断层）</h2>
        <ul className="tasks">
          {MAIN.map((p) => (
            <li key={p.path}>
              <a className="link" href={p.path}>{p.path}</a>
              <span className="hint"> — {p.name} · 数据：{p.src} · {p.status}</span>
            </li>
          ))}
        </ul>
      </section>
      <footer className="hint">
        说明：/tasks/[taskId] 动态页请从任务列表点入；/share/[token]、/diary/[date] 为参数页。所有 fixture 页仅作视觉参考，不冒充真实数据。
      </footer>
    </main>
  );
}
