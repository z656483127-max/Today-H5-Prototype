// Shared by the static Muse page and the feedback API. The code is the wire value.
(function () {
  const entries = [
    ['thumbs_up', '👍', '赞同'], ['heart', '❤️', '喜欢'], ['celebrate', '🎉', '庆祝'],
    ['wave', '👋', '打招呼'], ['got_it', '👌', '收到'], ['looking_into_it', '👀', '正在查看'],
    ['using_browser', '🌐', '正在使用浏览器'],
  ].map(([code, emoji, label]) => Object.freeze({ code, emoji, label }));
  const contract = Object.freeze({
    entries: Object.freeze(entries),
    resolve(value) {
      return entries.find((item) => item.code === value || item.emoji === value || (value === '❤' && item.code === 'heart')) || null;
    },
  });
  if (typeof module === 'object' && module.exports) module.exports = contract;
  if (typeof window !== 'undefined') window.TomorrowReactions = contract;
})();
