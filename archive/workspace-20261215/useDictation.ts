import { useCallback, useEffect, useRef, useState } from 'react';

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  abort(): void;
};
type Engine = new () => Recognition;

export function useDictation(enabled: boolean, append: (text: string) => void) {
  const active = useRef<Recognition | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [listening, setListening] = useState(false);
  const [notice, notify] = useState('');

  const cancel = useCallback((message = '') => {
    const session = active.current;
    active.current = null;
    window.clearTimeout(timer.current);
    setListening(false);
    notify(message);
    // Invalidate callbacks before abort, including late permission responses.
    session?.abort();
  }, []);

  useEffect(() => {
    const hide = () => { if (document.hidden) cancel(); };
    const leave = () => cancel();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
      cancel();
    };
  }, [enabled, cancel]);

  function start() {
    if (!enabled || active.current || document.hidden) return;
    const host = window as Window & { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine };
    const Recognizer = host.SpeechRecognition || host.webkitSpeechRecognition;
    if (!window.isSecureContext || !Recognizer) {
      notify('当前浏览器或连接不支持语音输入，请使用键盘。');
      return;
    }
    try {
      const session = new Recognizer();
      active.current = session;
      session.lang = 'zh-CN';
      session.continuous = false;
      session.interimResults = false;
      session.onresult = ({ results }) => {
        if (active.current !== session || document.hidden) return;
        const text = Array.from(results).filter(r => r.isFinal).map(r => r[0]?.transcript).join('').trim();
        if (!text) return;
        cancel('已添加到草稿，请核对后发送。');
        append(text);
      };
      session.onerror = ({ error }) => {
        if (active.current !== session) return;
        cancel(['not-allowed', 'service-not-allowed'].includes(error)
          ? '未获麦克风或语音服务权限，请检查浏览器设置。'
          : '语音识别失败，请重试或使用键盘。');
      };
      session.onend = () => {
        if (active.current === session) cancel('没有听清，请再试一次。');
      };
      setListening(true);
      notify('请说话，说完后自动转写。');
      timer.current = window.setTimeout(() => cancel('听写超时，请重新开始。'), 30000);
      session.start();
    } catch {
      cancel('无法启动语音输入，请检查麦克风。');
    }
  }
  return { listening, notice, start, cancel };
}
