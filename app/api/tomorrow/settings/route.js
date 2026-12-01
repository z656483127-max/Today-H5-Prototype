import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// O8+J2 设置持久化：把外观（明暗三档 + 字号）与语音三开关（asr/tts/read）同步到后端显式偏好域。
// 存储形态 = explicitPrefs 的文案行（固定 id + 「主题：dark」「字号：large」「语音朗读：关」…），
//   已有行走 updateText、新行走 create（sqlite 为 INSERT OR REPLACE），重复 POST 不积压重复行；用户自由偏好不受影响。
// 读取 = 按文案前缀解析，listByOwner 已按 updated_at DESC，同一标签先出现（较新）生效；
//   未设置一律 null（不猜默认值）；voice 布尔用文案「开/关」。
// 协议：theme ∈ light|dark|system；fontSize ∈ small|medium|large；voice.{asr,tts,read} 为布尔。
// 前端仍是本机 localStorage 为主、本端点为增强同步（写失败前端静默），映射见 tomorrow.html（O8+J2）。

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

// 文案标签（写与读共用，保证往返一致）：asr=语音输入 / tts=语音合成 / read=语音朗读
function readSettings(actor) {
  const rows = storeForOwner(actor).explicitPrefs.listByOwner(actor) || [];
  const out = { theme: null, fontSize: null, voice: { asr: null, tts: null, read: null } };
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
  });
  return { object: 'settings', theme: out.theme, fontSize: out.fontSize, voice: out.voice };
}

export async function GET(request) {
  return readForOwner(request, function(actor){ return readSettings(actor); });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(errorBody('demo.invalid_input', '请求体必须是对象'), { status: 400 });
  }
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
  if (!writes.length) {
    return NextResponse.json(errorBody('demo.invalid_input', '没有可写的设置字段（theme/fontSize/voice）'), { status: 400 });
  }
  const store = storeForOwner(session.actor);
  writes.forEach(function(w){
    const cur = store.explicitPrefs.get(w.id);
    if (cur && cur.ownerId === session.actor) { store.explicitPrefs.updateText({ id: w.id, ownerId: session.actor, text: w.text }); }
    else { store.explicitPrefs.create({ id: w.id, ownerId: session.actor, text: w.text }); }
  });
  return NextResponse.json(readSettings(session.actor), { headers: session.headers });
}
