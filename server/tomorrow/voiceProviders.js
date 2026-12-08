import {randomUUID} from 'node:crypto';
import WebSocket from 'next/dist/compiled/ws/index.js';

export function aliAsr({audio,contentType,signal}) {
  if(contentType!=='audio/pcm' || audio.length % 2 || audio.length>32000*30) throw new Error('invalid PCM');
  // ③ 取消竞态：挂断/插话后已取消的请求不再建立 WebSocket（不残留连接）
  if(signal.aborted)return Promise.reject(signal.reason || new DOMException('The operation was aborted','AbortError'));
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const url='wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime';
    const ws=new WebSocket(url,{headers:{Authorization:'Bearer '+process.env.DASHSCOPE_API_KEY}});
    const sentences=[];
    let sent=false, done=false;
    function finish(error){
      if(done)return;
      done=true;
      signal.removeEventListener('abort',abort);
      ws.close();
      if(error)reject(error); else resolve({text:sentences.join('')});
    }
    const abort=()=>finish(signal.reason || new DOMException('The operation was aborted','AbortError'));
    const send=(type,data={})=>ws.send(JSON.stringify({event_id:randomUUID(),type,...data}));
    signal.addEventListener('abort',abort,{once:true});
    ws.on('open',()=>send('session.update',{session:{
      modalities:['text'],input_audio_format:'pcm',sample_rate:16000,
      input_audio_transcription:{language:'zh'},turn_detection:null,
    }}));
    ws.on('message',raw=>{
      try {
        const event=JSON.parse(raw.toString());
        if(event.type==='session.updated'&&!sent){
          sent=true;
          for(let i=0;i<audio.length;i+=3200)send('input_audio_buffer.append',{audio:audio.subarray(i,i+3200).toString('base64')});
          send('input_audio_buffer.commit');
          send('session.finish');
        } else if(event.type==='conversation.item.input_audio_transcription.completed'){
          if(typeof event.transcript==='string')sentences.push(event.transcript);
        } else if(event.type==='session.finished')finish();
        else if(event.type==='error'||event.type==='conversation.item.input_audio_transcription.failed')finish(new Error('ASR provider error'));
      } catch(error){finish(error);}
    });
    ws.on('error',finish);
    ws.on('close',()=>finish(new Error('ASR disconnected before completion')));
  });
}

export async function volcTts({text,signal}){
  if(signal && signal.aborted) throw (signal.reason || new DOMException('The operation was aborted','AbortError'));
  const response=await fetch('https://openspeech.bytedance.com/api/v3/tts/unidirectional',{
    method:'POST', signal, headers:{
      'Content-Type':'application/json',
      'X-Api-App-Id':process.env.VOLC_TTS_APP_ID,
      'X-Api-Access-Key':process.env.VOLC_TTS_ACCESS_TOKEN,
      'X-Api-Resource-Id':process.env.VOLC_TTS_RESOURCE_ID || 'seed-tts-2.0',
      'X-Api-Request-Id':randomUUID(),
    },
    body:JSON.stringify({user:{uid:'tomorrow'},req_params:{
      text,speaker:process.env.VOLC_TTS_SPEAKER || 'zh_female_xiaohe_uranus_bigtts',
      audio_params:{format:'mp3',sample_rate:24000,speech_rate:0},
    }}),
  });
  if(!response.ok || !response.body)throw new Error('TTS HTTP failure');
  const decoder=new TextDecoder();
  const reader=response.body.getReader();
  let pending='',size=0,complete=false;
  const chunks=[];
  function consume(line){
    if(!line.trim())return;
    const event=JSON.parse(line);
    if(event.code===20000000){complete=true;return;}
    if(event.code!==0)throw new Error('TTS provider failure');
    if(typeof event.data==='string'&&event.data){
      const chunk=Buffer.from(event.data,'base64');
      size+=chunk.length;
      if(size>8*1024*1024)throw new Error('TTS output limit');
      chunks.push(chunk);
    }
  }
  try {
    while(!complete){
      const {done,value}=await reader.read();
      pending+=done?decoder.decode():decoder.decode(value,{stream:true});
      if(pending.length>12*1024*1024)throw new Error('TTS response too large');
      const lines=pending.split('\n');
      pending=lines.pop();
      for(const line of lines)consume(line);
      if(done){consume(pending);break;}
    }
  } finally {
    try {await reader.cancel();} finally {reader.releaseLock();}
  }
  if(!complete||!size)throw new Error('Incomplete audio');
  return {audio:Buffer.concat(chunks),contentType:'audio/mpeg'};
}
