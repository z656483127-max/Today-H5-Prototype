export default {
  reactStrictMode: true,
  serverExternalPackages: ['esbuild', '@tailwindcss/node', 'lightningcss'],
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
