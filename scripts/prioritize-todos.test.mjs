import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./prioritize-todos.mjs', import.meta.url));

function writeData(t, body) {
  const folder = mkdtempSync(path.join(tmpdir(), 'todo-board-'));
  const data = path.join(folder, '功能总图.mjs');
  writeFileSync(data, body, 'utf8');
  t.after(() => { unlinkSync(data); rmdirSync(folder); });
  return data;
}

function feature(id, status, pri, extra = {}) {
  return { id, name: id, status, pri, gap: '缺口 ' + id, ...extra };
}

test('保留各档的可施工缺口，排除能力已完成、H5 边界、旧样本和统计项', (t) => {
  const rows = [
    feature('B1', 'done', 'P0'),
    feature('D7', 'done', 'P0', { followUp: true }),
    feature('A9', 'backend', 'P0'),
    feature('P6', 'backend', 'P1', { blockedBy: ['B1'] }),
    feature('L1', 'boundary', 'P1', { followUp: true }),
    feature('E1', 'shell', 'P0', { followUp: true }),
    feature('I5', 'none', 'P3'),
    feature('METRIC', 'none', 'P3', { rowType: 'metric' }),
    feature('N1', 'none', 'P2'),
    feature('N2', 'none', 'P2', { blockedBy: ['N1', 'UNKNOWN'] }),
  ];
  const own = [feature('X9', 'local', 'P3')];
  const data = writeData(t, 'export const FEATURES=' + JSON.stringify(rows) + ';\n'
    + 'export const TOMORROW_ONLY=' + JSON.stringify(own) + ';');
  const result = spawnSync(process.execPath, [script, '--data', data], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const board = JSON.parse(result.stdout);
  assert.deepEqual(board.P0.map(({ id, gap }) => [id, gap]), [['D7', '缺口 D7'], ['A9', '缺口 A9']]);
  assert.deepEqual(board.P1.map(({ id }) => id), ['P6']);
  assert.deepEqual(board.P2.map(({ id }) => id), ['N1']);
  assert.deepEqual(board.P3.map(({ id }) => id), ['X9']);
  assert.deepEqual(board.blocked, [{
    id: 'N2', name: 'N2', status: 'none', gap: '缺口 N2', blockedBy: ['N1', 'UNKNOWN'],
  }]);
});

test('支持环境数据路径和旧功能数据导出；数据格式错误会显式失败', (t) => {
  const data = writeData(t, 'export const FEATURES=' + JSON.stringify([feature('T', 'backend', 'P1')]));
  const env = { ...process.env, TOMORROW_MASTER_DATA: data };
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).P1.map(({ id }) => id), ['T']);

  const malformed = writeData(t, 'export const FEATURES = {};');
  const invalid = spawnSync(process.execPath, [script, '--data', malformed], { encoding: 'utf8', env });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /需导出 FEATURES 数组/);
  assert.equal(invalid.stdout, '');
});
