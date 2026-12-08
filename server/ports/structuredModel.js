import { complete } from '../../lib/llm.js';

// Domains own their expected shapes and evidence checks. This port owns the
// transport response, including explicit rejection of synthetic content.
export async function requestModelJson({ messages, temperature, signal, mockMessage }, transport = complete) {
  const reply = await transport({ messages, json: true, temperature, signal });
  if (!reply || reply.ok === false) {
    return { ok: false, code: reply?.code || 'provider_error', message: reply?.message || 'model failed' };
  }
  if (reply.mocked) return { ok: false, code: 'model_not_enabled', message: mockMessage };
  try {
    return { ok: true, value: JSON.parse(reply.content || '{}') };
  } catch {
    return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' };
  }
}
