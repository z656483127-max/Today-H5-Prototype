// 主页面脚本策略（2026-12-06，TCK 第二道防线）：AI 写的卡片代码在页面里运行；静态闸门之外，
// 浏览器层禁止"把文本当代码执行"（eval / new Function / 字符串定时器）——script-src 不带 'unsafe-eval'。
// 'unsafe-inline' 保留：页面现有内联脚本（含 import map）不改；blob: 用于宿主加载卡片 widget.mjs。
//
// 2026-12-08 B1（总问题清单 P0）：补齐 default-src / connect-src 等——此前只限制 script-src，
// 卡片代码即使绕过 TCK 闸门，仍可用 fetch/XHR/WebSocket/WebSocketStream/sendBeacon 把页面数据发到任意外站。
//   · connect-src 只放 'self'：页面所有请求都是同源 /api/*；语音 WS 走同源 /api/voice/ws
//     （Chrome 实测 connect-src 'self' 允许同源 ws://；公网 cpolar 访问时 'self' 就是 cpolar 源本身）。
//     DashScope / 火山 / DeepSeek 的 key 只在服务端与语音桥，浏览器不需要直连这些域，故不额外放行。
//   · img-src 必须保留外站：信息流要显示外站新闻配图（卡片自己的 <img> 由 elementGuard 收紧到 data:image）。
//   · style-src 允许内联：页面与卡片大量内联样式；font/media 只放自身 / data: / blob:。
//   · object-src / base-uri / form-action 收口（禁插件、禁 <base> 劫持、表单只许同源提交）。
// 注意：gzip 直出快路径（server.js / server-3803.js）绕过 Next/middleware，两处入口另行引用本 PAGE_CSP。
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');
// 2026-12-11：/tomorrow-muse.html 已归档（docs/archive/tomorrow-muse/），不再作为发布页配 CSP。
const CSP_PAGES = ['/tomorrow.html', '/card-v2-preview.html'];

export default {
  reactStrictMode: true,
  async headers() {
    return CSP_PAGES.map((source) => ({ source, headers: [{ key: 'Content-Security-Policy', value: PAGE_CSP }] }));
  },
  // TCK 打包器在服务端运行时加载这些包（含原生二进制），不交给 webpack 打包
  // 附件解析（C1 2026-12-10）：pdfjs-dist / mammoth 都是纯 JS 包，内含 CMap/字体等运行时资源，
  // 由 Node 端按路径读取，必须 external（否则 webpack 会把 CMap 资源路径打散）。
  serverExternalPackages: ['esbuild', '@tailwindcss/node', '@tailwindcss/oxide', 'lightningcss', 'acorn', 'pdfjs-dist', 'mammoth'],
  async redirects() {
    return [
      {source:'/', destination:'/tomorrow.html', permanent:false},
      {source:'/today', destination:'/tomorrow.html?tab=today', permanent:false},
      {source:'/tomorrow', destination:'/tomorrow.html', permanent:false},
      {source:'/tasks', destination:'/tomorrow.html?tab=tasks', permanent:false},
      {source:'/tasks/:taskId', destination:'/tomorrow.html?tab=tasks&taskId=:taskId', permanent:false},
      {source:'/memory', destination:'/tomorrow.html?tab=memory', permanent:false},
      {source:'/profile', destination:'/tomorrow.html?tab=mine', permanent:false},
    ];
  },
};
