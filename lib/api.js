// EVIDENCE: A —— 与实测 BFF 契约一致
export async function getBatches(limit = 10) {
  const r = await fetch('/api/today-pages/v2/batches?limit=' + limit, { cache: 'no-store' });
  if (!r.ok) throw new Error('batches ' + r.status);
  return r.json();
}
export async function getBriefs() {
  const r = await fetch('/api/today-pages/v2/briefs', { cache: 'no-store' });
  return r.json();
}
export async function getPreferences() {
  const r = await fetch('/api/today-pages/v2/briefs/preferences', { cache: 'no-store' });
  return r.json();
}
export async function postFeedback(widgetId, kind) {
  return fetch('/api/today-pages/v2/widgets/' + widgetId + '/feedback', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind }),
  });
}
