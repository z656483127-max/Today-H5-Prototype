// 今天页「接下来」统一北京时间（P1，2026-12-10）：
// 现场（manual-test-时区线）同一任务北京 12-10 14:00：北京手机显示「今天 14:00」，洛杉矶手机显示「今天 22:00」。
// 任务卡 dueDisplayOf 已在 4daab62 修复；这里是另一处渲染链：renderNext → absLabel → dayLabel/hm（public/tomorrow.html）。
// 口径：业务时间 = 北京时间。做法同 4daab62：时间戳 +8h 后用 UTC getter 读，不依赖设备时区。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
// E1 瘦身：「接下来」实时组件整块原样搬到 public/tomorrow-live-widgets.js；静态切片仍按页面源口径查（页面 + 该脚本）。
const html = tomorrowPageSource() + '\n' +
  fs.readFileSync(path.join(root, 'public', 'tomorrow-live-widgets.js'), 'utf8');

const FIXED_NOW = Date.parse('2026-12-10T05:15:00+08:00'); // 北京 12-10 05:15（洛杉矶 12-09 13:15）
const TS_TODAY_14 = Date.parse('2026-12-10T14:00:00+08:00'); // 北京今天 14:00（洛杉矶 12-09 22:00）
const TS_TOMORROW_0030 = Date.parse('2026-12-11T00:30:00+08:00'); // 北京明天 00:30（洛杉矶 12-10 08:30）

function fnSource(name) {
  const start = html.indexOf('function ' + name + '(');
  assert.ok(start > 0, 'tomorrow.html 未找到 ' + name + ' 定义');
  let depth = 0;
  let i = html.indexOf('{', start);
  for (; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') { depth--; if (depth === 0) break; }
  }
  assert.ok(i < html.length, name + ' 大括号不配对');
  return html.slice(start, i + 1);
}

function bjHelperSource() {
  const vStart = html.indexOf('var BJ_TZ_OFFSET = ');
  assert.ok(vStart > 0, 'tomorrow.html 未找到 BJ_TZ_OFFSET 定义');
  const vEnd = html.indexOf(';', vStart) + 1;
  return html.slice(vStart, vEnd) + '\n' + fnSource('bjDayNo') + '\n' + fnSource('dayLabel') + '\n' + fnSource('hm') + '\n' + fnSource('absLabel');
}

// 模拟设备时区：本地 getter 按 offsetMinutes（东为正）返回，UTC getter 保持真实 UTC。
// 另带一个「修复前」同款本地时区实现作负控，证明本测试能抓住旧 bug（不是空过）。
function simContext(offsetMinutes) {
  const RealDate = Date;
  const off = offsetMinutes * 60000;
  class DeviceDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(FIXED_NOW);
      else if (args.length === 1) super(args[0]);
      else {
        const [y, mo, d, h = 0, mi = 0, s = 0, ms = 0] = args;
        super(RealDate.UTC(y, mo, d, h, mi, s, ms) - off);
      }
    }
    getFullYear() { return new RealDate(this.getTime() + off).getUTCFullYear(); }
    getMonth() { return new RealDate(this.getTime() + off).getUTCMonth(); }
    getDate() { return new RealDate(this.getTime() + off).getUTCDate(); }
    getDay() { return new RealDate(this.getTime() + off).getUTCDay(); }
    getHours() { return new RealDate(this.getTime() + off).getUTCHours(); }
    getMinutes() { return new RealDate(this.getTime() + off).getUTCMinutes(); }
    getSeconds() { return new RealDate(this.getTime() + off).getUTCSeconds(); }
    static now() { return FIXED_NOW; }
  }
  const ctx = vm.createContext({
    Date: DeviceDate, Number, Math, String,
    pad: (n) => (n < 10 ? '0' : '') + n,
    now: () => FIXED_NOW,
  });
  // 修复前同款（设备本地时区）：dayLabel 用 local getFullYear/getMonth/getDate，hm 用 getHours/getMinutes。
  const old = [
    'function oldAbsLabel(ts, nowMs){',
    '  var d = new Date(ts), t = new Date(nowMs);',
    '  var startT = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();',
    '  var startD = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();',
    '  var diff = Math.round((startD - startT) / 86400000);',
    '  var lab = diff === 0 ? "今天" : diff === 1 ? "明天" : diff === -1 ? "昨天" : (d.getMonth() + 1) + "月" + d.getDate() + "日";',
    '  return lab + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());',
    '}',
  ].join('\n');
  vm.runInContext(bjHelperSource() + '\n' + old + ';', ctx);
  return ctx;
}

test('② 「接下来」：同一时刻在 4 个设备时区都显示北京时间（今天 14:00 / 明天 00:30）', () => {
  for (const offset of [480, -480, 0, 840]) { // 北京 / 洛杉矶 / UTC / UTC+14
    const ctx = simContext(offset);
    assert.equal(ctx.absLabel(TS_TODAY_14), '今天 14:00', 'offset=' + offset + ' 时区仍须显示北京时间');
    assert.equal(ctx.absLabel(TS_TOMORROW_0030), '明天 00:30', 'offset=' + offset + ' 跨日也必须按北京日界');
    assert.equal(ctx.hm(TS_TODAY_14), '14:00');
    assert.equal(ctx.dayLabel(TS_TODAY_14), '今天');
  }
});

test('② 负控：修复前的本地时区实现确实会随设备变（LA 今天 22:00 vs 北京今天 14:00），证明测试敏感', () => {
  const la = simContext(-480);
  const bj = simContext(480);
  assert.equal(la.oldAbsLabel(TS_TODAY_14, FIXED_NOW), '今天 22:00', '修复前 LA 应显示 22:00（旧 bug 现场）');
  assert.equal(bj.oldAbsLabel(TS_TODAY_14, FIXED_NOW), '今天 14:00');
  assert.notEqual(la.oldAbsLabel(TS_TODAY_14, FIXED_NOW), bj.oldAbsLabel(TS_TODAY_14, FIXED_NOW));
  // 跨日负控：北京明天 00:30，LA 修复前会算成「明天 08:30」（同一天但时刻差 8 小时）
  assert.equal(la.oldAbsLabel(TS_TOMORROW_0030, FIXED_NOW), '明天 08:30');
  assert.equal(la.oldAbsLabel(TS_TOMORROW_0030, FIXED_NOW) === bj.oldAbsLabel(TS_TOMORROW_0030, FIXED_NOW), false);
});

test('② 静态接线：dayLabel/hm 不再用设备本地 getter，absLabel 仍由二者组成，renderNext 走 absLabel', () => {
  for (const name of ['dayLabel', 'hm']) {
    const src = fnSource(name);
    assert.match(src, /BJ_TZ_OFFSET/, name + ' 必须使用北京时间偏移');
    assert.match(src, /getUTC/, name + ' 必须用 UTC getter 读北京时间');
    assert.doesNotMatch(src, /\.get(?:Hours|Minutes|Date|Month|FullYear|Day|Seconds)\(/, name + ' 不得再用设备本地 getter');
  }
  assert.match(html, /function absLabel\(ts\)\{ return dayLabel\(ts\) \+ " " \+ hm\(ts\); \}/);
  assert.match(html, /var BJ_TZ_OFFSET = 28800000;/);
  assert.match(html, /setText\(metaEl, absLabel\(next\.at\)/);
});
