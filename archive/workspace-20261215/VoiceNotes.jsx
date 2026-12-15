import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { RequestState, Result } from './Shared';
import { pcm16 } from './voiceBridge';

function release(job) {
  clearTimeout(job.timer);
  job.stream?.getTracks().forEach(track => track.stop());
  job.processor?.disconnect();
  if (job.context?.state !== 'closed') job.context?.close().catch(() => {});
}

export default function VoiceNotes() {
  const notes = useResource('voice/notes');
  const active = useRef(null);
  const [phase, set] = useState('');
  const [error, fail] = useState('');
  const [preview, edit] = useState(null);
  const operation = useRef(null);
  const [saving, lock] = useState(false);
  useEffect(() => {
    function cancel() {
      const job = active.current;
      if (!job) return;
      active.current = null;
      job.controller.abort();
      release(job);
      set('');
    }
    window.addEventListener('pagehide', cancel);
    return () => { cancel(); window.removeEventListener('pagehide', cancel); };
  }, []);

  async function stop(job) {
    if (job !== active.current || job.stopped) return;
    job.stopped = true;
    release(job);
    set('正在转写…');
    try {
      const audio = new Blob(job.chunks, { type: 'audio/pcm' });
      const result = await api('voice/asr', 'POST', audio, job.controller.signal);
      if (job !== active.current) return;
      if (!result.text?.trim()) throw Error('没有识别到文字，请重试。');
      edit(result.text);
      operation.current = null;
    } catch (e) { if (!job.controller.signal.aborted) fail(e.message); }
    finally { if (job === active.current) { active.current = null; set(''); } }
  }

  async function start() {
    if (active.current) return;
    fail('');
    const job = { controller: new AbortController(), chunks: [] };
    active.current = job;
    set('正在请求麦克风权限…');
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio || !navigator.mediaDevices?.getUserMedia) throw Error('此浏览器不支持麦克风录音。');
      job.context = new Audio();
      await job.context.resume();
      if (job !== active.current) return;
      job.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (job !== active.current) { release(job); return; }
      job.processor = job.context.createScriptProcessor(4096, 1, 1);
      let lastSpeech;
      job.processor.onaudioprocess = event => {
        if (job !== active.current || job.stopped) return;
        const samples = pcm16(event.inputBuffer);
        job.chunks.push(samples);
        if (samples.some(v => Math.abs(v) > 900)) lastSpeech = performance.now();
        if (lastSpeech && performance.now() - lastSpeech > 900) stop(job);
      };
      job.context.createMediaStreamSource(job.stream).connect(job.processor);
      job.processor.connect(job.context.destination);
      job.timer = setTimeout(() => stop(job), 30000);
      set('正在录音，说完停顿或点停止');
    } catch (e) {
      release(job);
      if (job === active.current) {
        active.current = null;
        fail('录不了音，请检查权限后重试。' + e.message);
        set('');
      }
    }
  }

  async function save() {
    const text = preview.trim();
    if (saving || !text || text.length > 2000) return;
    if (text !== operation.current?.text) operation.current = { text, operationId: 'vn-' + crypto.randomUUID() };
    lock(true);
    fail('');
    try {
      const result = await api('voice/notes', 'POST', operation.current);
      if (!result.ok) throw Error('保存尚未确认，请重试。');
      notes.reload();
      edit(null);
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }

  const recording = phase.startsWith('正在录音');
  return <>
    <p className="subtle">录音会发送到服务端转写，确认后只保存文字。</p>
    <Button disabled={!!phase && !recording} onClick={() => recording ? stop(active.current) : start()}>
      {recording ? '停止并转写' : '录一条语音笔记'}
    </Button>
    <RequestState notice={phase} error={preview == null && error}/>
    <Result resource={notes}>{({ items }) => items.length
      ? items.map(note => <p key={note.id || note.at}>{note.text}<small>{note.source || '语音 · 转写'}</small></p>)
      : <p className="pc-empty">还没有语音笔记。点上面「录一条语音笔记」，确认后保存的转写会留在这里。</p>}</Result>
    {preview !== null && <Modal title="转写预览" busy={saving} onClose={() => { edit(null); fail(''); }}>
      <label className="tm-field">确认没问题再保存，最多 2000 字。
        <textarea rows={4} value={preview} disabled={saving} onChange={e => edit(e.target.value)}/>
      </label>
      <RequestState error={error}/>
      <Button disabled={saving || !preview.trim() || preview.trim().length > 2000} onClick={save}>确认保存</Button>
    </Modal>}
  </>;
}
