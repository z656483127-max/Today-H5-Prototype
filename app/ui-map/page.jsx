"use client";

// UI 地图（批次A F8 修正：由 app/**/page.jsx 实际清单生成；数据源区分种子与运行读取；动态参数页不写死示例 id）
const MAIN = [
  { path: "/browser", name: "\u6d4f\u89c8\u5668", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/calendar", name: "\u65e5\u5386", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/demo", name: "\u6f14\u793a\u6570\u636e", src: "demo/localStorage\uff08\u6f14\u793a\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/dev-components", name: "\u7ec4\u4ef6\u8bca\u65ad\u9884\u89c8\uff08\u6a21\u62df\u6837\u4f8b\uff09", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/diaries", name: "\u65e5\u8bb0", src: "store \u8bfb\u53d6\uff08\u79cd\u5b50+\u8fd0\u884c\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/diary/[date]", name: "\u65e5\u8bb0\u8be6\u60c5", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/files", name: "\u6587\u4ef6", src: "store.tasks.outputFiles \u6d3e\u751f\uff08\u79cd\u5b50+\u8fd0\u884c\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/health", name: "\u5065\u5eb7\u6982\u89c8", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/health/reports", name: "\u5065\u5eb7\u62a5\u544a", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/health/signals", name: "\u5065\u5eb7\u4fe1\u53f7", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/memory", name: "\u8bb0\u5fc6", src: "\u539f\u578b memory \u6a21\u5757\uff08\u79cd\u5b50+\u8fd0\u884c\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/onboarding", name: "\u5f15\u5bfc", src: "demo/localStorage\uff08\u6f14\u793a\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/p5", name: "\u5224\u65ad\u5c42\u63a7\u5236\u53f0", src: "P5 \u9694\u79bb\u5e93\uff08\u771f\u5b9e\u95ed\u73af\uff0c\u8bca\u65ad\u5165\u53e3\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/profile", name: "\u6211\u7684", src: "demo/localStorage\uff08\u6f14\u793a\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/routines", name: "\u4f8b\u7a0b", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings", name: "\u8bbe\u7f6e", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/channels", name: "\u6e20\u9053", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/connectors", name: "\u8fde\u63a5\u5668", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/devices", name: "\u8bbe\u5907", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/general", name: "\u901a\u7528", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/model", name: "\u6a21\u578b", src: "/api/pricing/status + modelStatus\uff08\u5b9e\u9645\u6a21\u5f0f\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/skills", name: "\u6280\u80fd", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/settings/subscription", name: "\u8ba2\u9605", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/share/[token]", name: "\u5206\u4eab\uff08\u53c2\u6570\u9875\uff09", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/tasks", name: "\u4efb\u52a1\u5217\u8868", src: "\u4e3b\u5e93 tasks\uff08\u771f\u5b9e\u8bfb\u56de\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/tasks/[taskId]", name: "\u4efb\u52a1\u8be6\u60c5", src: "\u4e3b\u5e93 tasks\uff08\u52a8\u6001\u53c2\u6570\uff0c\u4ece\u4efb\u52a1\u5217\u8868\u70b9\u5165\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/today", name: "\u4eca\u65e5", src: "fixture \u5361\u7247\uff08\u89c6\u89c9\u53c2\u8003\uff0c\u975e\u5224\u65ad\u8f93\u51fa\uff09", status: "可打开（本轮 200 抽查）" },
  { path: "/tomorrow", name: "Tomorrow \u4ea7\u54c1\u5165\u53e3\uff08\u6279\u6b21A \u63a5\u7ebf\uff09", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" },
  { path: "/ui-map", name: "UI \u5730\u56fe", src: "fixture/\u9759\u6001\u5360\u4f4d", status: "可打开（本轮 200 抽查）" }
];

const DEMO = [
  { path: "http://127.0.0.1:3100/tomorrow", name: "\u9a8c\u8bc1\u4ed3 D0-D2\uff08\u89c4\u5219\u751f\u6210\u2192\u786e\u8ba4\u2192\u5904\u7f6e\u2192\u5237\u65b0\uff09", src: "\u9694\u79bb\u6f14\u793a\u5e93 .data", status: "D0-D2 已交" },
];

export default function UiMap() {
  return (
    <main className="wrap">
      <header className="head">
        <h1>H5 UI 地图</h1>
        <p className="sub">共 29 个页面入口 + 验证仓 DEMO。数据源区分「种子来源 / 运行读取」；fixture 页仅视觉参考。</p>
      </header>
      <section className="card">
        <h2>Tomorrow 产品入口</h2>
        <ul className="tasks">
          <li><a className="link" href="/tomorrow">/tomorrow 产品原型（输入→预览→确认→任务→成果→完成/稍后）</a><span className="hint"> · 主库 tasks（真实读写） · 批次A 已接线</span></li>
          <li><a className="link" href="/dev-components">/dev-components 组件诊断预览</a><span className="hint"> · 模拟样例（子A 产出）</span></li>
          {DEMO.map((p) => (
            <li key={p.path}><a className="link" href={p.path} target="_blank" rel="noreferrer">{p.name}</a><span className="hint"> · {p.src} · {p.status}</span></li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h2>主工程页面</h2>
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
        注：/tasks/[taskId]、/diary/[date]、/share/[token] 为动态参数页；请从列表页进入。本页为开发诊断入口；产品导航待批次B统一。
      </footer>
    </main>
  );
}
