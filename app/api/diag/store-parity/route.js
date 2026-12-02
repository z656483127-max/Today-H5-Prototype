import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { jsonStore, sqliteStore } from '@/server/tomorrow/application/persistence';

export const dynamic = 'force-dynamic';

// 对照：只比较 A 级语义签名（集合 + 计数 + 关键字段），不比较 JSON 字面顺序
function fixtureIds() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'batches.json'), 'utf8'));
    return new Set((j.batches || []).map((b) => b.id));
  } catch (e) { return null; }
}
function batchSig(rs) {
  const ids = fixtureIds();
  const list = rs.batches.filter((b) => (ids ? ids.has(b.id) : !/-[a-z0-9]{6}$/.test(b.id)));
  return list.map((b) => [b.id, b.kind, b.pushedAt, b.widgets.length]).sort();
}
function briefSig(briefs) {
  return briefs.map((b) => [b.id, b.kind, b.templateId, b.version, b.enabled, b.schedule?.time]).sort();
}
function prefSig(p) {
  return Object.keys(p).sort().map((k) => [k, p[k].text, p[k].version, p[k].isDefault]);
}
function flagSig(flags) {
  return flags.map((f) => [f.key, JSON.stringify(f.value), f.source]).sort();
}

export async function GET() {
  const checks = {};
  try { checks.batches = { json: batchSig(jsonStore.batches.list({ limit: 200 })), sqlite: batchSig(sqliteStore.batches.list({ limit: 200 })) }; } catch (e) { checks.batches = { error: String(e.message) }; }
  try { checks.briefs = { json: briefSig(jsonStore.briefs.list()), sqlite: briefSig(sqliteStore.briefs.list()) }; } catch (e) { checks.briefs = { error: String(e.message) }; }
  try { checks.preferences = { json: prefSig(jsonStore.preferences.get()), sqlite: prefSig(sqliteStore.preferences.get()) }; } catch (e) { checks.preferences = { error: String(e.message) }; }
  try { checks.flags = { json: flagSig(jsonStore.flags.list()), sqlite: flagSig(sqliteStore.flags.list()) }; } catch (e) { checks.flags = { error: String(e.message) }; }
  const result = {};
  for (const [k, v] of Object.entries(checks)) {
    if (v.error) { result[k] = { equal: false, error: v.error }; continue; }
    const a = JSON.stringify(v.json), b = JSON.stringify(v.sqlite);
    result[k] = { equal: a === b };
    if (a !== b) {
      result[k].jsonCount = v.json.length; result[k].sqliteCount = v.sqlite.length;
      const n = Math.max(v.json.length, v.sqlite.length);
      result[k].mismatch = [];
      for (let i = 0; i < n && result[k].mismatch.length < 3; i++) {
        if (JSON.stringify(v.json[i]) !== JSON.stringify(v.sqlite[i])) {
          result[k].mismatch.push({ i, json: v.json[i], sqlite: v.sqlite[i] });
        }
      }
    }
  }
  const allEqual = Object.values(result).every((c) => c.equal === true);
  return NextResponse.json({ backend: process.env.STORE_BACKEND || 'sqlite', allEqual, checks: result });
}
