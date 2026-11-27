import {createHash} from 'node:crypto';
import {gate,CAP} from './capability.js';

// Adapted contract semantics from XAgent ports/llm.go: cancellation, stop-only output,
// and not-sent vs sent/streaming failures. No provider transport is imported here.
// H2 错误契约（own 命名，语义对齐 XAgent）：
//   provider_not_configured（gate 拒绝）· request_not_sent（传输未发出，可重发）
//   upstream_http_<status>（按码判重试：仅 429/502/503/504 retryable）
//   stream_failed_after_start（流已建立后失败，绝不盲目重放）· usage 三态（unknown≠0）
export class ProviderFault extends Error {
  constructor(code, phase = 'sent', opts = {}) {
    super(code);
    this.code = code;
    this.phase = ['not_sent', 'sent', 'streaming'].includes(phase) ? phase : 'sent';
    this.retryable = opts.retryable === true;
    if (Number.isInteger(opts.status)) this.status = opts.status;
  }
}
const RETRYABLE_STATUS = [429, 502, 503, 504];
// 把 provider 抛出的原始错误分类为我们的错误契约（不识别的一律 provider_error，不盲目重试）
// fallbackPhase：provider 抛错时网关当时的本地阶段（流已开始时为 streaming），用于 provider_error 归类。
export function classifyProviderError(e, fallbackPhase = 'sent') {
  if (e instanceof ProviderFault) return e;
  const status = Number.isInteger(e && e.status) ? e.status : null;
  if (status) return new ProviderFault('upstream_http_' + status, 'sent', { retryable: RETRYABLE_STATUS.includes(status), status });
  const msg = String((e && e.message) || e || '');
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|socket|network/i.test(msg)) {
    return new ProviderFault('request_not_sent', 'not_sent', { retryable: true });
  }
  if (/cancelled|aborted/i.test(msg)) return new ProviderFault('cancelled', 'not_sent', { retryable: false });
  return new ProviderFault('provider_error', fallbackPhase, { retryable: false });
}
const DEFAULTS={maxRequestsPerActor:10,maxConcurrent:2,maxInputBytes:16000,maxOutputBytes:16000,timeoutMs:5000,maxEntries:256,cacheTtlMs:300000};
const bytes=s=>Buffer.byteLength(s,'utf8');
const identity=x=>typeof x==='string'&&x.trim().length>0&&x.length<=128&&!x.includes('\0');
const failure=(code,phase='not_sent',opts={})=>{const err={code,phase,retryable:opts.retryable===true};if(Number.isInteger(opts.status))err.status=opts.status;return {ok:false,error:err,usage:{inputTokens:null,outputTokens:null,source:'unknown'}};};

export function createPlannerGateway({provider,mode='fake',env=process.env,policy={}}={}) {
  if(!['fake','real'].includes(mode))throw new Error('invalid gateway mode');
  const limits={...DEFAULTS,...policy};
  for(const [key,value] of Object.entries(limits))if(!(key in DEFAULTS)||!Number.isSafeInteger(value)||value<1)throw new Error('invalid gateway policy: '+key);
  if(limits.timeoutMs>2147483647||limits.cacheTtlMs>2147483647)throw new Error('timer policy exceeds Node timer range');
  if(!provider||typeof provider.complete!=='function'||provider.kind!==mode)throw new Error('provider kind must match mode');
  const entries=new Map(),attempts=new Map();let active=0,providerCalls=0,refused=0;
  const reject=code=>{refused++;return Promise.resolve({...failure(code),mode});};
  const prune=()=>{const now=Date.now();for(const [key,e] of entries)if(e.completedAt&&now-e.completedAt>=limits.cacheTtlMs)entries.delete(key);};

  function complete(request,{signal,onText}={}) {
    if(!request||!identity(request.actor)||!identity(request.requestId)||!Array.isArray(request.messages)||request.messages.length<1||request.messages.length>32)return reject('invalid_request');
    const messages=[];
    for(const m of request.messages){if(!m||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string')return reject('invalid_request');messages.push({role:m.role,content:m.content});}
    if(!messages.some(m=>m.role==='user')||bytes(JSON.stringify(messages))>limits.maxInputBytes)return reject('input_limit');
    if(signal?.aborted)return reject('cancelled');
    if(mode==='real'){const access=gate(CAP.REAL_MODEL,env);if(!access.ok)return reject(access.code);}
    prune();
    const key=request.actor+'\0'+request.requestId;
    const fingerprint=createHash('sha256').update(JSON.stringify(messages)).digest('hex');
    const existing=entries.get(key);
    if(existing){if(existing.fingerprint!==fingerprint)return reject('request_conflict');return existing.promise.then(r=>({...r,replayed:true}));}
    if(entries.size>=limits.maxEntries||(!attempts.has(request.actor)&&attempts.size>=limits.maxEntries))return reject('capacity_exhausted');
    if((attempts.get(request.actor)||0)>=limits.maxRequestsPerActor)return reject('request_budget');
    if(active>=limits.maxConcurrent)return reject('concurrency_limit');
    attempts.set(request.actor,(attempts.get(request.actor)||0)+1);active++;
    const controller=new AbortController();let phase='not_sent',settled=false,size=0,streamFailure=null;const chunks=[];
    let interrupt;
    const interrupted=new Promise((_,reject)=>{interrupt=reject;});
    const stop=code=>{const fault=new ProviderFault(code,phase);interrupt(fault);controller.abort();};
    const abort=()=>stop('cancelled');signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>stop('timeout'),limits.timeoutMs);
    const failStream=code=>{streamFailure=new ProviderFault(code,phase);interrupt(streamFailure);controller.abort();throw streamFailure;};
    const emit=chunk=>{
      if(settled||controller.signal.aborted)return;
      if(typeof chunk!=='string')return failStream('invalid_response');
      size+=bytes(chunk);if(size>limits.maxOutputBytes)return failStream('output_limit');
      phase='streaming';chunks.push(chunk);
      try{onText?.(chunk);}catch{return failStream('consumer_error');}
    };
    const work=Promise.resolve().then(()=>{
      if(controller.signal.aborted)throw new ProviderFault('cancelled','not_sent');
      phase='sent';providerCalls++;
      return provider.complete({requestId:request.requestId,messages,signal:controller.signal,onText:emit});
    }).then(result=>{
      if(streamFailure)throw streamFailure;
      if(controller.signal.aborted)throw new ProviderFault('cancelled',phase);
      if(!result||typeof result.text!=='string'||bytes(result.text)>limits.maxOutputBytes)throw new ProviderFault('invalid_response',phase);
      if(result.finish!=='stop')throw new ProviderFault('incomplete_output',phase);
      if(chunks.length&&chunks.join('')!==result.text)throw new ProviderFault('inconsistent_output',phase);
      const u=result.usage;
      const valid=n=>Number.isSafeInteger(n)&&n>=0;
      // H2 用量三态：已确认（合法数值，source=provider/synthetic，含确认的 0）vs 未知（null，source=unknown）。
      // 未知 ≠ 0：provider 未上报时不得当作 0 用量记账。
      const usage=u&&valid(u.inputTokens)&&valid(u.outputTokens)?{inputTokens:u.inputTokens,outputTokens:u.outputTokens,source:mode==='real'?'provider':'synthetic'}:{inputTokens:null,outputTokens:null,source:'unknown'};
      return {ok:true,text:result.text,finish:'stop',usage,mode,replayed:false};
    });
    // A timed-out provider that ignores cancellation retains its slot until it settles.
    work.then(()=>active--,()=>active--);
    const entry={fingerprint,completedAt:null,promise:null};
    entry.promise=Promise.race([work,interrupted]).catch(e=>{
      const f=classifyProviderError(e,phase);
      return {...failure(f.code,f.phase,{retryable:f.retryable,status:f.status}),mode};
    }).finally(()=>{
      settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);entry.completedAt=Date.now();
      const expiry=setTimeout(()=>{if(entries.get(key)===entry)entries.delete(key);},limits.cacheTtlMs);expiry.unref?.();
    });
    entries.set(key,entry);
    return entry.promise;
  }
  return {complete,stats(actor){return {mode,active,providerCalls,refused,attempts:attempts.get(actor)||0,cached:entries.size};}};
}
