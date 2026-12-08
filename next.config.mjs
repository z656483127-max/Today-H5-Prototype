// 主页面脚本策略（2026-12-06，TCK 第二道防线）：AI 写的卡片代码在页面里运行；静态闸门之外，
// 浏览器层禁止"把文本当代码执行"（eval / new Function / 字符串定时器）——script-src 不带 'unsafe-eval'。
// 'unsafe-inline' 保留：页面现有内联脚本（含 import map）不改；blob: 用于宿主加载卡片 widget.mjs。
// 只约束脚本与插件，不碰样式/图片/接口，避免误伤现有功能。
export const PAGE_CSP = "script-src 'self' 'unsafe-inline' blob:; object-src 'none'; base-uri 'self'";
const CSP_PAGES = ['/tomorrow.html', '/card-v2-preview.html'];

export default {
  reactStrictMode: true,
  async headers() {
    return CSP_PAGES.map((source) => ({ source, headers: [{ key: 'Content-Security-Policy', value: PAGE_CSP }] }));
  },
  // TCK 打包器在服务端运行时加载这些包（含原生二进制），不交给 webpack 打包
  serverExternalPackages: ['esbuild', '@tailwindcss/node', '@tailwindcss/oxide', 'lightningcss', 'acorn'],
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
