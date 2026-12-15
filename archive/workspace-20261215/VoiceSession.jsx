import { useEffect, useRef, useState } from 'react';
import { AudioLines, Contrast, Keyboard, MicOff, Moon, Pause, Phone, Sun } from 'lucide-react';
import { Modal } from '@/components/tomorrow/design';
import Avatar from './Avatar';
import { startVoice } from './voiceBridge';
import { api } from './api';
import './voice-session.css';

const modes = [['light', '浅色', '浅色模式 · 太阳', Sun], ['system', '系统', '跟随系统模式', Contrast], ['dark', '深色', '深色模式 · 月亮', Moon]];
const initial = { phase: 'idle', label: '点「说话」开始连续对话' };

function Clock({ seconds }) {
  return <span className="vs-time">{[Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')}</span>;
}

export default function VoiceSession({ assistantName, onClose, conversationId, onSend, read, theme, settings, apply }) {
  const [seconds, tick] = useState(0);
  const [caps, caption] = useState(true);
  const [muted, mute] = useState(false);
  const [mode, changeMode] = useState(theme || settings?.data?.theme || 'system');
  const [saving, save] = useState(false);
  const [error, fail] = useState('');
  const [view, set] = useState(initial);
  const call = useRef(null);
  const began = useRef(Date.now());
  const update = patch => set(old => ({ ...old, ...patch }));
  useEffect(() => {
    const interval = setInterval(() => tick(Math.floor((Date.now() - began.current) / 1000)), 1000);
    const stop = () => call.current?.close('已暂停 · 页面已离开');
    const visibility = () => { if (document.hidden) stop(); };
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stop();
      clearInterval(interval);
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [conversationId]);
  async function switchMode(theme) {
    if (saving || mode === theme) return;
    save(true);
    fail('');
    try {
      const fresh = await api('settings', 'POST', { theme });
      if (fresh.theme !== theme) throw Error('未能核实主题，请重试。');
      apply?.(fresh);
      changeMode(theme);
    } catch (error) { fail(error.message); }
    finally { save(false); }
  }
  function end(keyboard = false) {
    call.current?.close();
    onClose(keyboard, seconds);
  }
  const busy = ['speaking', 'thinking'].includes(view.phase);
  const start = () => {
    if (muted || document.hidden) return;
    if (call.current) {
      if (busy) call.current.interrupt();
      else call.current.close('已暂停连续对话');
      return;
    }
    try {
      call.current = startVoice({ conversationId, onSend, read, update, finish(label) {
        call.current = null;
        update({ phase: 'idle', label });
      } });
    } catch (error) { update({ phase: 'idle', label: error.message }); }
  };
  const state = muted ? 'muted' : view.phase;
  const talk = busy ? '打断' : view.phase === 'idle' ? '说话一轮' : '暂停连续对话';
  return <Modal title="语音对话" onClose={() => end()}>
    <div className="vs-call" data-phase={state} data-mode={mode}>
      <div className="vs-top">
        <strong>语音对话</strong><span className="vs-live"/><Clock seconds={seconds}/>
        <div className="vs-mode" role="group" aria-label="深浅模式切换">
          {modes.map(([key, label, name, Icon]) =>
            <button key={key} disabled={saving} aria-pressed={mode === key} aria-label={name} onClick={() => switchMode(key)}>
              <Icon size={15} aria-hidden="true"/><span>{label}</span>
            </button>)}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="vs-stage">
        <button className="vs-avatar" disabled={muted} aria-label={assistantName + ' 的形象 · ' + talk} onClick={start}>
          <i aria-hidden="true"/><i aria-hidden="true"/><i aria-hidden="true"/>
          <Avatar size={168} state={view.phase === 'idle' && !muted ? 'listening' : state}/>
        </button>
        <p className="vs-label" role="status">{muted ? '已静音' : view.label}</p>
        <p className="vs-sub">{muted ? '我听不见你，点麦克风继续' : view.phase === 'listening' ? '说完自动发送 · 说「停」暂停' : ''}</p>
        <span className="vs-wave" aria-hidden="true">{Array.from({ length: 36 }, (_, i) => <i key={i}/>)}</span>
      </div>
      <div className="vs-transcript" aria-live="polite" tabIndex={caps && (view.user || view.bot) ? 0 : -1}>
        {caps && view.user && <p><b>你</b>{view.user}</p>}
        {caps && view.bot && <p><b>{assistantName}</b>{view.bot}</p>}
      </div>
      <p className="vs-hint">点中间按钮说话 · 它说话时，点按钮或点它都能打断</p>
      <div className="vs-dock" role="group" aria-label="语音控制">
        <button className="vs-cc" aria-label="字幕开关" aria-pressed={caps} onClick={() => caption(!caps)}>CC</button>
        <button aria-label="切回打字" onClick={() => end(true)}><Keyboard size={23}/></button>
        <button className="vs-talk" data-initial-focus="" aria-label={talk} disabled={muted} onClick={start}>
          {busy ? <Pause size={25}/> : <AudioLines size={25}/>}
        </button>
        <button aria-label="静音" aria-pressed={muted} onClick={() => {
          call.current?.close(initial.label);
          update(initial);
          mute(!muted);
        }}><MicOff size={23}/></button>
        <button aria-label="结束语音对话" onClick={() => end()}><Phone size={23}/></button>
      </div>
    </div>
  </Modal>;
}
