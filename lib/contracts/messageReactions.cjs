// Shared by the static Muse page and the feedback API. The code is the wire value.
const entries = [
  ['thumbs_up', '👍', '赞同'], ['heart', '❤️', '喜欢'], ['celebrate', '🎉', '庆祝'],
  ['wave', '👋', '打招呼'], ['got_it', '👌', '收到'], ['looking_into_it', '👀', '正在查看'],
  ['using_browser', '🌐', '正在使用浏览器'],
].map(([code, emoji, label]) => Object.freeze({ code, emoji, label }));

module.exports = Object.freeze({
  entries: Object.freeze(entries),
  resolve(value) {
    return entries.find((item) => item.code === value || item.emoji === value || (value === '❤' && item.code === 'heart')) || null;
  },
});
