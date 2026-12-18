/*
 * today-schedule 模块：经典版「今天的安排」纵向切片。
 * 数据来自后端读模型 GET /api/tomorrow/views/today（合并规则在服务端），这里只负责渲染。
 * DOM 结构与旧 todaySched 保持同一套 class，样式与 data-goto 跳转不变；可随时切回旧逻辑。
 */

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

const KIND_LABEL = { event: '日程', routine: '例程', task: '待办' };

function render(view) {
  const rows = Array.isArray(view && view.timeline) ? view.timeline : [];
  const missing = view && view.partial && Array.isArray(view.partial.missing) ? view.partial.missing : [];
  const missingNames = missing.map((key) => ({ events: '日程', routines: '例程', tasks: '待办' }[key] || key)).filter(Boolean);
  let html = '';
  if (!rows.length) {
    // 有来源没读到时不能说「今天没有安排」——那是假空；只如实说缺了什么，并给可恢复的重试。
    html += missingNames.length
      ? '<p class="today-sched-state today-sched-partial">部分安排暂时没取到（' + esc(missingNames.join('、')) + '），稍后再试。</p>'
      : '<p class="today-sched-state">今天没有安排。</p>';
  }
  rows.forEach((row) => {
    const kind = Object.prototype.hasOwnProperty.call(KIND_LABEL, row && row.kind) ? row.kind : 'task';
    const time = row && row.time != null ? row.time : (row && row.timeLabel != null ? row.timeLabel : '');
    const label = row && row.label ? row.label : KIND_LABEL[kind];
    const title = row && row.title != null ? row.title : '';
    const location = row && row.location ? row.location : '';
    html += '<div class="today-sched-row k-' + kind + '">'
      + '<span class="today-sched-time">' + esc(time) + '</span>'
      + '<span class="today-sched-kind k-' + kind + '">' + esc(label) + '</span>'
      + '<span class="today-sched-title">' + esc(title) + '</span>'
      + (location ? '<span class="today-sched-loc">' + esc(location) + '</span>' : '')
      + '</div>';
  });
  const counts = (view && view.counts) || {};
  const overdue = Number(counts.overdue) || 0;
  if (overdue > 0) {
    html += '<button type="button" class="today-sched-more" data-goto="tasks">还有 '
      + overdue + ' 件更早的已逾期待办 · 去任务页处理 →</button>';
  }
  if (missingNames.length) {
    if (rows.length) html += '<p class="today-sched-state today-sched-partial">部分安排暂时没取到（' + esc(missingNames.join('、')) + '），上面只列了已读到的部分。</p>';
    html += '<button type="button" class="btn btn-ghost today-sched-retry" id="tmTodaySchedRetry">重试</button>';
  }
  return html;
}

export function registerTodaySchedule(TM) {
  let seq = 0;
  let rendered = false;
  let eventsBound = false;

  function root() {
    return document.getElementById('todaySchedBody');
  }

  async function refresh() {
    const el = root();
    if (!el) return;
    if (!eventsBound) {
      eventsBound = true;
      el.addEventListener('click', (event) => {
        const target = event.target && event.target.closest ? event.target.closest('#tmTodaySchedRetry') : null;
        if (target) refresh();
      });
    }
    const my = ++seq;
    if (!rendered) el.innerHTML = '<p class="today-sched-state">正在读你今天的安排…</p>';
    try {
      const view = await TM.api.get('views/today');
      if (my !== seq) return;
      if (!view || typeof view !== 'object' || !Array.isArray(view.timeline)) {
        throw new Error('today-view shape invalid');
      }
      el.innerHTML = render(view);
      rendered = !(view.partial && Array.isArray(view.partial.missing) && view.partial.missing.length);
    } catch (error) {
      if (my !== seq) return;
      rendered = false;
      el.innerHTML = '<p class="today-sched-state">今天的安排暂时没取到。</p>'
        + '<button type="button" class="btn btn-ghost today-sched-retry" id="tmTodaySchedRetry">重试</button>';
      TM.telemetry.recordError(error, { url: 'views/today' });
    }
  }

  TM.registerModule('today-schedule', {
    manifestModule: 'today',
    async mount() {
      await refresh();
    },
    refresh,
  });
}
