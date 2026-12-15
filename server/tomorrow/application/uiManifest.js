// B1 · UI manifest（L4 应用服务，只读、纯构造）：GET /api/tomorrow/ui-manifest
// 给经典版/新前端一份「哪些模块/功能可用、当前是否账号模式」的清单；不替代 /api/tomorrow/capabilities
// （那是模型能力目录，本清单只描述 UI 模块与开关）。
//
// 口径一律复用仓库真实开关（不新造 flag）：
//   · habits / goals：habits/service.js#habitsEnabled（TOMORROW_HABITS==='1'）；关闭时模块 reason='feature_disabled'
//   · authn：authn/config.js#authnEnabled（TOMORROW_AUTHN_ENABLED==='1'）；顶层与 features 各一份
//   · voice：与 judge/voiceCapability.js 同口径——ASR/TTS 开关为 '1' 且对应供应商凭据已配置（不发起任何调用）
//   · voiceNotes：语音笔记读口（GET /api/tomorrow/voice/notes）始终可用
//   · push：PUSH_VAPID_PRIVATE 为有效 32 字节 base64url 私钥（真正发送时仍由 pushService fail-closed 校验）
// 纯函数：不读库、不写库、不调模型、不读请求；路由经 readForOwner 鉴权后调用。
import { authnEnabled } from '../authn/config.js';
import { habitsEnabled } from '../habits/service.js';

export const UI_MANIFEST_VERSION = 1;

function voiceAvailability(env = process.env) {
  const asr = env.TOMORROW_ASR_ENABLED === '1' && Boolean(env.DASHSCOPE_API_KEY);
  const tts = env.TOMORROW_TTS_ENABLED === '1' && Boolean(env.VOLC_TTS_APP_ID && env.VOLC_TTS_ACCESS_TOKEN);
  return { asr, tts, enabled: asr || tts };
}

function pushConfigured(env = process.env) {
  const privateKey = env.PUSH_VAPID_PRIVATE;
  if (typeof privateKey !== 'string' || !privateKey.trim()) return false;
  try {
    return Buffer.from(privateKey, 'base64url').length === 32;
  } catch {
    return false;
  }
}

function modulesOf(habits) {
  const disabled = habits ? {} : { reason: 'feature_disabled' };
  return [
    { id: 'chat', title: '对话', tab: 'chat', enabled: true },
    { id: 'today', title: '明天', tab: 'today', enabled: true },
    { id: 'tasks', title: '任务', tab: 'tasks', enabled: true },
    { id: 'memory', title: '记忆', tab: 'memory', enabled: true },
    { id: 'mine', title: '我的', tab: 'mine', enabled: true },
    // 习惯/目标共用同一开关（TOMORROW_HABITS）；经典版 tabbar 没有独立 tab，故不带 tab 字段。
    { id: 'habits', title: '习惯', enabled: habits, ...disabled },
    { id: 'goals', title: '目标', enabled: habits, ...disabled },
  ];
}

/** 构造 UI manifest（纯函数，可注入 env/nowMs）。 */
export function buildUiManifest({ env = process.env, nowMs = Date.now() } = {}) {
  const habits = habitsEnabled(env);
  const authn = authnEnabled(env);
  const voice = voiceAvailability(env);
  const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return {
    object: 'ui-manifest',
    schemaVersion: UI_MANIFEST_VERSION,
    generatedAt: new Date(ms).toISOString(),
    authn,
    groups: [
      { id: 'primary', title: '主导航', modules: ['chat', 'today', 'tasks', 'memory', 'mine'] },
      { id: 'growth', title: '习惯与目标', modules: ['habits', 'goals'] },
    ],
    modules: modulesOf(habits),
    features: {
      habits,
      goals: habits,
      voice: voice.enabled,
      voiceNotes: true,
      push: pushConfigured(env),
      authn,
    },
  };
}

export default { buildUiManifest, UI_MANIFEST_VERSION };
