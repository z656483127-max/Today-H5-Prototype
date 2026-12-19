// 12-10 盘点 P0：后端就绪、前端没接上的五项接线（+ 后台任务能停）——接线与假成功回归
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { artifactOf, artifactMarker, artifactClaimCorrection } from './chat/reply.js';
import { executeTool } from '../../lib/tools.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const html = tomorrowPageSource();
const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
const board = fs.readFileSync(new URL('../../app/api/tomorrow/insight-board/route.js', import.meta.url), 'utf8');

test('③ 文档生成：工具结果带 downloadUrl（此前被丢，用户拿不到文件）', async () => {
  const r = await executeTool('generate_document', { format: 'docx', title: '周报', markdown: '# 周报' }, {
    generateDocument: async () => ({ ok: true, filename: '周报.docx', mime: 'application/x', buffer: Buffer.from('x'), hash: 'abcdef123456', downloadUrl: '/api/generate/v1/artifacts/abcdef123456?dl=1', previewUrl: null }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.downloadUrl, '/api/generate/v1/artifacts/abcdef123456?dl=1');
  assert.match(r.hint, /下载卡会由系统自动附/);
});

test('③ 下载卡标记：只认本服务相对链接；文档/页面各自口径', () => {
  const a = artifactOf('generate_document', { filename: '周报.docx', downloadUrl: '/api/generate/v1/artifacts/abcdef123456?dl=1' });
  assert.equal(artifactMarker(a), '\n\n【文件】周报.docx｜/api/generate/v1/artifacts/abcdef123456?dl=1');
  const p = artifactOf('generate_visual_page', { filename: 'viz.html', url: '/api/generate/v1/artifacts/abcdef123456' });
  assert.match(artifactMarker(p), /^\n\n【页面】viz\.html｜/);
  assert.equal(artifactOf('generate_document', { downloadUrl: 'https://evil.example/x' }), null);
  assert.equal(artifactOf('web_search', { downloadUrl: '/api/generate/v1/artifacts/abcdef123456' }), null);
  assert.equal(artifactMarker(null), '');
});

test('④ 照见：服务端条目带 id；认/不认写回 insight-board，不再只改本机；没有最小一步不显示「走最小一步」', () => {
  assert.match(board, /id: \(rec && rec\.id\) \|\| ''/);
  assert.match(html, /window\.__v4InsightOutcome\(it\.id, "对"/);
  assert.match(html, /window\.__v4InsightOutcome\(it\.id, "不是"/);
  assert.match(html, /\(!it\.step \? '' : it\.state !== "stepped"/);
  assert.match(v4, /api\('POST', 'insight-board', \{ recordId: recordId, outcome: outcome \}\)/);
});

test('①②⑤⑥ 前端接线：文件读进记忆 / 时机反馈 / 毕业 / 后台任务停下', () => {
  assert.match(html, /window\.__v4Attach && window\.__v4Attach\(attachInput\.files\[0\]\)/);
  for (const k of ["api('POST', 'memory/files'", "api('GET', 'memory/files'", "api('DELETE', 'memory/files/", "api('POST', 'timing/feedback'", "api('GET', 'timing/feedback'",
    "action: 'stop'", "targetKind: kind", 'el.dataset.pid']) {
    assert.ok(v4.includes(k) || html.includes(k), '缺接线：' + k);
  }
});

test('③ 交叉验证抓到：模型照抄历史标记编出 404 链接 / 说「下载卡在下面」却没生成 → 当场更正；真生成的不打扰', () => {
  const real = { kind: 'document', filename: 'a.docx', url: '/api/generate/v1/artifacts/abcdef123456?dl=1' };
  assert.match(artifactClaimCorrection('文档做好了，下载卡在下面。\n\n【文件】a.docx｜/api/generate/v1/artifacts/FAKEFAKEFAKE?dl=1', []), /没生成成功/);
  assert.match(artifactClaimCorrection('文档做好了，下载卡在下面。', []), /没生成成功/);
  assert.match(artifactClaimCorrection('好的，PDF 已经生成，请查收。', []), /没生成成功/);
  assert.match(artifactClaimCorrection('已生成 PDF，请下载。', []), /没生成成功/);
  assert.match(artifactClaimCorrection('【文件】a.docx｜/api/generate/v1/artifacts/FAKEFAKEFAKE?dl=1', [real]), /以下面这张下载卡为准/);
  assert.equal(artifactClaimCorrection('做好了，下载卡在下面。', [real]), '');
  assert.equal(artifactClaimCorrection('好的，记下了', []), '');
  // 交接 20261218 §2.2：提问/提议/澄清不是声称做好，不得追加「没生成成功」更正；完成态说法仍拦。
  for (const t of ['我可以帮你生成 PDF，请先提供需要转换的内容。', '你希望生成 PDF 还是 Word？', '要不要我把它做成 PPT？', '文档生成需要你先给我材料。']) {
    assert.equal(artifactClaimCorrection(t, []), '', '澄清/提议不误伤：' + t);
  }
  for (const t of ['PDF 已经生成好了', '文件已经做好了', '生成了一份 PDF', 'PDF生成好了', '已经做好一份Word']) {
    assert.match(artifactClaimCorrection(t, []), /没生成成功/, '完成态假成功仍拦：' + t);
  }
  assert.equal(artifactClaimCorrection('上周那份文档你看了吗', []), '');
});

test('12-10 用户定：照见 12 格 / 三级递进 / 毕业是算法参数，不给用户看（留给管理平台）', () => {
  assert.match(html, /hidden data-admin-only="insight-grid"/);
  assert.match(html, /hidden data-admin-only="graduation"/);
  assert.match(html, /window\.__tmInsightGrid && S\.insights\.length \? \["懂你","助你","成就你","延续你"\] : \[\]/);
  assert.ok(!/new MutationObserver\(function \(\) \{ if \(!ins\.hidden\) graduation\(\)/.test(v4));
});
