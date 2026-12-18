import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { onboardingDoneForActor, ONBOARDING_ACCOUNT_EPOCH_MS } from '@/server/tomorrow/application/profile';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export { onboardingDoneForActor, ONBOARDING_ACCOUNT_EPOCH_MS };

export const dynamic = 'force-dynamic';

// O8+J2 设置持久化：把外观（明暗三档 + 字号）与语音三开关（asr/tts/read）同步到后端显式偏好域。
// 存储形态 = explicitPrefs 的文案行（固定 id + 「主题：dark」「字号：large」「语音朗读：关」…），
//   已有行走 updateText、新行走 create（sqlite 为 INSERT OR REPLACE），重复 POST 不积压重复行；用户自由偏好不受影响。
// 读取 = 按文案前缀解析，listByOwner 已按 updated_at DESC，同一标签先出现（较新）生效；
//   未设置一律 null（不猜默认值）；voice 布尔用文案「开/关」。
// 协议：theme ∈ light|dark|system；fontSize ∈ small|medium|large；voice.{asr,tts,read} 为布尔；
//   onboardingDone 为布尔（账号级「已完成引导」，跨 origin/重新登录不再重弹；文本「已引导：是/否」，未设置读回 null）。
// 前端仍是本机 localStorage 为主、本端点为增强同步（写失败返回非 200 错误信封），映射见 tomorrow.html（O8+J2）。
// CAS 覆盖范围（task-120 澄清）：仅 MANAGE_BYPASS=1 时 POST 走 managementPreferences.compareAndSet（需 operationId/
//   expectedVersion/expectedHash + preferences.edit 授权）；MANAGE_BYPASS=0 时忽略这些快照字段，仍写旧 explicitPrefs 表，
//   不做 managed CAS、不推进管理快照版本。GET 返回的 version/contentHash 只是读回元数据；关态读回会合并同 owner 管理条目。

const THEME_VALUES = ['light', 'dark', 'system'];
const THEME_ALIAS = { 深色: 'dark', 浅色: 'light', 系统: 'system', 跟随系统: 'system' };
const FONT_VALUES = ['small', 'medium', 'large'];
const FONT_ALIAS = { 小: 'small', 中: 'medium', 大: 'large' };
const ON_WORDS = ['开', 'on', 'true', '1'];
const OFF_WORDS = ['关', 'off', 'false', '0'];

function normTheme(v) { return THEME_ALIAS[v] || (THEME_VALUES.indexOf(v) >= 0 ? v : null); }
function normFont(v) { return FONT_ALIAS[v] || (FONT_VALUES.indexOf(v) >= 0 ? v : null); }
function normOnOff(v) {
  if (ON_WORDS.indexOf(v) >= 0) return true;
  if (OFF_WORDS.indexOf(v) >= 0) return false;
  return null;
}
function normOnboardingDone(v) {
  if (v === '是' || ON_WORDS.indexOf(v) >= 0) return true;
  if (v === '否' || OFF_WORDS.indexOf(v) >= 0) return false;
  return null;
}

// 文案标签（写与读共用，保证往返一致）：asr=语音输入 / tts=语音合成 / read=语音朗读
function readSettings(actor) {
  const rows = storeForOwner(actor).explicitPrefs.listByOwner(actor) || [];
  const out = { theme: null, fontSize: null, voice: { asr: null, tts: null, read: null }, onboardingDone: null };
  rows.forEach(function(r){
    const t = String(r.text || '').trim();
    const i = t.indexOf('：');
    if (i <= 0) return;
    const label = t.slice(0, i);
    const value = t.slice(i + 1).trim();
    if (label === '主题' && out.theme === null) { out.theme = normTheme(value); }
    else if (label === '字号' && out.fontSize === null) { out.fontSize = normFont(value); }
    else if (label === '语音朗读' && out.voice.read === null) { out.voice.read = normOnOff(value); }
    else if (label === '语音输入' && out.voice.asr === null) { out.voice.asr = normOnOff(value); }
    else if (label === '语音合成' && out.voice.tts === null) { out.voice.tts = normOnOff(value); }
    else if (label === '已引导' && out.onboardingDone === null) { out.onboardingDone = normOnboardingDone(value); }
  });
  const result = { object: 'settings', theme: out.theme, fontSize: out.fontSize, voice: out.voice, onboardingDone: onboardingDoneForActor(actor, out.onboardingDone) };
  // 读回统一：附带当前管理快照版本/哈希，供客户端在 MANAGE_BYPASS=1（CAS 权威）时带版本写入；
  // 关态下这些字段只是只读元数据，POST 仍走既有旧表语义。
  try {
    const r = storeForOwner(actor).managementPreferences.read(actor);
    if (r && r.ok) { result.version = r.snapshot.version; result.contentHash = r.snapshot.contentHash; }
  } catch { /* metadata unavailable: legacy readback still returns values */ }
  return result;
}

export async function GET(request) {
  return readForOwner(request, function(actor){ return readSettings(actor); });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const writes = [];
  if (body.theme !== undefined) {
    const theme = normTheme(String(body.theme).trim());
    if (!theme) return NextResponse.json(errorBody('demo.invalid_input', 'theme 仅支持 light/dark/system'), { status: 400 });
    writes.push({ id: 'setting-theme', text: '主题：' + theme });
  }
  if (body.fontSize !== undefined) {
    const fontSize = normFont(String(body.fontSize).trim());
    if (!fontSize) return NextResponse.json(errorBody('demo.invalid_input', 'fontSize 仅支持 small/medium/large'), { status: 400 });
    writes.push({ id: 'setting-fontSize', text: '字号：' + fontSize });
  }
  if (body.voice !== undefined) {
    if (!body.voice || typeof body.voice !== 'object' || Array.isArray(body.voice)) {
      return NextResponse.json(errorBody('demo.invalid_input', 'voice 必须是 {asr?,tts?,read?} 对象'), { status: 400 });
    }
    const voiceRows = [
      { key: 'asr', id: 'setting-voice-asr', label: '语音输入' },
      { key: 'tts', id: 'setting-voice-tts', label: '语音合成' },
      { key: 'read', id: 'setting-voice-read', label: '语音朗读' },
    ];
    let bad = false;
    voiceRows.forEach(function(row){
      const v = body.voice[row.key];
      if (v === undefined) return;
      if (typeof v !== 'boolean') { bad = true; return; }
      writes.push({ id: row.id, text: row.label + '：' + (v ? '开' : '关') });
    });
    if (bad) return NextResponse.json(errorBody('demo.invalid_input', 'voice.asr/tts/read 仅支持布尔值'), { status: 400 });
  }
  if (body.onboardingDone !== undefined) {
    if (typeof body.onboardingDone !== 'boolean') {
      return NextResponse.json(errorBody('demo.invalid_input', 'onboardingDone 仅支持布尔值'), { status: 400 });
    }
    writes.push({ id: 'setting-onboarding', text: '已引导：' + (body.onboardingDone ? '是' : '否') });
  }
  if (!writes.length) {
    return NextResponse.json(errorBody('demo.invalid_input', '没有可写的设置字段（theme/fontSize/voice/onboardingDone）'), { status: 400 });
  }
  try {
    const store = storeForOwner(session.actor);
    if (process.env.MANAGE_BYPASS === '1') {
      const result = store.managementPreferences.compareAndSet({actor:session.actor,operationId:body.operationId,expectedVersion:body.expectedVersion,expectedHash:body.expectedHash,payload:{type:'preferenceEntries',entries:writes},nowMs:Date.now()});
      if (!result?.ok) return NextResponse.json(errorBody(result?.code || 'settings.write_failed', result?.message || '设置未保存，请刷新后重试'), {status:result?.status || 503,headers:session.headers});
      return NextResponse.json({...readSettings(session.actor),version:result.snapshot.version,contentHash:result.snapshot.contentHash}, {headers:session.headers});
    }
    for (const w of writes) {
      const cur = store.explicitPrefs.get(w.id);
      const input = {...w, ownerId:session.actor};
      const result = cur && cur.ownerId === session.actor ? store.explicitPrefs.updateText(input) : store.explicitPrefs.create(input);
      if (!result?.ok) return NextResponse.json(errorBody(result?.code || 'settings.write_failed', result?.message || '设置未保存，请刷新后重试'), {status:result?.status || 503,headers:session.headers});
    }
    return NextResponse.json(readSettings(session.actor), { headers: session.headers });
  } catch {
    return NextResponse.json(errorBody('settings.storage_error','设置未保存或回执读取失败，请刷新核对'),{status:503,headers:session.headers});
  }
}
