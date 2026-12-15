import { useCallback, useEffect, useRef, useState } from 'react';

export function useReader(visible: boolean, conversation: string, enabled: boolean) {
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const [playing, setPlaying] = useState('');
  const [notice, notify] = useState('');
  const stop = useCallback(() => {
    if (current.current) {
      current.current = null;
      window.speechSynthesis.cancel();
    }
    setPlaying('');
    notify('');
  }, []);

  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [visible, conversation, enabled, stop]);

  function read(id: string, text: string) {
    stop();
    if (!visible || !enabled || document.hidden || id === playing) return;
    const synth = window.speechSynthesis;
    const voice = synth?.getVoices().find(v => v.localService && /^zh[-_]CN$/i.test(v.lang));
    if (!voice || !window.SpeechSynthesisUtterance) {
      notify('未找到本地普通话语音，请检查系统语音设置或使用经典版。');
      return;
    }
    const message = new SpeechSynthesisUtterance(text.replace(/【文件】[^\n]+/g, '附件').replace(/https?:\/\/\S+/g, '链接'));
    message.voice = voice;
    message.lang = voice.lang;
    const finish = (failed: boolean) => {
      if (current.current !== message) return;
      current.current = null;
      setPlaying('');
      if (failed) notify('朗读失败，请手动重试。');
    };
    message.onend = () => finish(false);
    message.onerror = () => finish(true);
    current.current = message;
    setPlaying(id);
    try { synth.speak(message); } catch { finish(true); }
  }
  return { playing, notice, read, stop };
}
