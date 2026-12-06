export default {
  reactStrictMode: true,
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
