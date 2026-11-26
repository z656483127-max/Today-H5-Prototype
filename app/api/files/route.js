import { NextResponse } from 'next/server';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- files 页无独立云端契约（实测无网络请求）；
// 这里用已实测的 tasks.outputFiles 做真实文件投影（字段逐字来自 /v1/tasks）
export async function GET() {
  const tasks = store.tasks.list({ limit: 100 });
  const files = [];
  for (const t of tasks) {
    for (const f of t.outputFiles || []) {
      files.push({ filename: f.filename, url: f.url, type: f.type, iconName: f.iconName, sizeBytes: f.sizeBytes, title: f.title, summary: f.summary, taskName: t.name, taskId: t.id });
    }
  }
  return NextResponse.json({ object: 'list', data: files, total: files.length });
}
