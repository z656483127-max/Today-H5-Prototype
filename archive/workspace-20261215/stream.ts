export async function consume(response: Response, turn: string, update: (value: string) => void) {
  if (!response.ok || !response.body) {
    const error = await response.json().catch(() => null);
    throw Error(error?.message || '对话暂时不可用');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let answer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      for (const frame of frames) {
        const name = frame.match(/^event: *(.*)$/m)?.[1]?.trim();
        if (!name || !['message.delta', 'turn.completed', 'turn.failed', 'turn.cancelled'].includes(name)) continue;
        const data = JSON.parse(frame.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5)).join('\n'));
        if (data.turnId && data.turnId !== turn) continue;
        if (name === 'turn.completed' && data.turnId === turn) return answer;
        if (name === 'message.delta' && typeof data.delta === 'string') {
          answer += data.delta;
          update(answer);
        }
        if (name === 'turn.failed' || name === 'turn.cancelled') throw Error('本次回复未完成');
      }
      if (done) throw Error('连接中断，回复可能不完整');
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
