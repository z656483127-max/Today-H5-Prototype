export default {
  reactStrictMode: true,
  async redirects() {
    return [
      {source:'/', destination:'/tomorrow-muse.html', permanent:false},
      {source:'/today', destination:'/tomorrow-muse.html?tab=today', permanent:false},
      {source:'/tomorrow', destination:'/tomorrow-muse.html', permanent:false},
      {source:'/tasks', destination:'/tomorrow-muse.html?tab=tasks', permanent:false},
      {source:'/tasks/:taskId', destination:'/tomorrow-muse.html?tab=tasks&taskId=:taskId', permanent:false},
      {source:'/memory', destination:'/tomorrow-muse.html?tab=memory', permanent:false},
      {source:'/profile', destination:'/tomorrow-muse.html?tab=mine', permanent:false},
    ];
  },
};
