import path from 'node:path';
import { createHash } from 'node:crypto';
import { appendConfirmedNote, readVoiceNotes, clearConfirmedNotes } from '../voiceNoteStore.js';

export const FRAME_MAX_BYTES = 100 * 1024;
const framePath = env => path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'video-frames.json');
export function saveVideoFrame({ actor, frameId, capturedAt, jpeg, env = process.env, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor || typeof frameId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(frameId) || !Number.isSafeInteger(capturedAt) || Math.abs(capturedAt-now)>300000 || typeof jpeg !== 'string' || jpeg.length > Math.ceil(FRAME_MAX_BYTES/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) return { ok:false,code:'frame.invalid_input' };
  const bytes = Buffer.from(jpeg,'base64');
  if (bytes.length<4 || bytes.length>FRAME_MAX_BYTES || bytes[0]!==255 || bytes[1]!==216 || bytes.at(-2)!==255 || bytes.at(-1)!==217) return {ok:false,code:'frame.invalid_jpeg'};
  const hash = createHash('sha256').update(bytes).digest('hex');
  return appendConfirmedNote({actor,filePath:framePath(env)}, frames => {
    const prior=frames.find(frame=>frame.id===frameId);
    if(prior) return prior.sha256===hash&&prior.capturedAt===capturedAt ? {ok:true,created:false,note:prior} : {ok:false,code:'frame.conflict'};
    if(frames.length>=120) return {ok:false,code:'frame.capacity',message:'已保存120帧，请停止采集并清理已保存画面后重试'};
    if(frames.length&&now-frames[0].receivedAt<950) return {ok:false,code:'frame.rate_limited'};
    return {ok:true,created:true,note:{id:frameId,type:'video.frame',capturedAt,receivedAt:now,mimeType:'image/jpeg',sha256:hash,bytes:bytes.length,jpeg}};
  });
}
export function listVideoFrames(actor,env=process.env){
  const result=readVoiceNotes({actor,filePath:framePath(env)},120);
  return result.ok?{ok:true,items:result.items.map(({jpeg,...metadata})=>metadata)}:result;
}

export function clearVideoFrames(actor, env = process.env) {
  const result = clearConfirmedNotes({ actor, filePath: framePath(env) });
  if (!result.ok) return result;
  return { ok: true, object: 'video-frame-clear', removed: result.removed };
}
