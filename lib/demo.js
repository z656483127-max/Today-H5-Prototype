// DEMO-ONLY 本地演示状态机（localStorage）
// 使用边界：仅 demo/onboarding/share/settings(model,skills,layout)/routines/profile 的演示部分
// 真实数据入口：/api/today-pages/v2/*、/api/tasks、/api/diaries、/api/memories/overview、/api/health/overview、/api/{connectors,devices,channels,agent,pricing/status,config,browser/sessions,files}
'use client';

import { useEffect, useState } from 'react';
import { TODAY_CARDS, TASKS, ROUTINES, MEMORIES, HEALTH, AGENT, MODELS, CONNECTORS, SKILLS, CHANNELS, PLANS, USAGE } from './fake';
import { generateCards } from './cardgen';

const KEY = 'today-demo-v1';

const TEMPLATES = [
  ...TODAY_CARDS,
  { id: 'c4', kind: 'market', title: '你关注的 3 只基金今日 +0.8%', subtitle: '较昨日回升，波动在正常区间', body: [{ type: 'kv', items: [{ k: '今日', v: '+0.82%' }, { k: '本周', v: '+1.6%' }, { k: '持仓', v: '3 只' }] }, { type: 'text', text: '今天没有需要操作的点，继续持有即可。' }], actions: [{ id: 'a1', label: '看看详情', action: 'chat.fill', variant: 'primary' }] },
  { id: 'c5', kind: 'brief', title: '下午 14:30 原型对齐提醒', subtitle: '还有 2 小时', body: [{ type: 'timeline', items: [{ time: '14:00', text: '准备交互清单' }, { time: '14:30', text: '和设计对齐' }] }], actions: [{ id: 'a1', label: '帮我准备清单', action: 'chat.fill', variant: 'primary' }] },
];

function seed() {
  return {
    cards: generateCards({ count: 6, seed: 20261125 }),
    memories: [...MEMORIES],
    tasks: [...TASKS],
    routines: [...ROUTINES],
    connectors: [...CONNECTORS],
    channels: [...CHANNELS],
    plan: 'pro',
    usage: { ...USAGE, items: USAGE.items.map((u) => ({ ...u })) },
    agent: { ...AGENT },
    onboardingDone: false,
    flows: {},
    tmpCardSeq: 0,
    lastTool: null,
  };
}

export function read() {
  if (typeof window === 'undefined') return seed();
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return seed();
    const parsed = JSON.parse(raw);
    return { ...seed(), ...parsed };
  } catch {
    return seed();
  }
}

export function write(next) {
  if (typeof window === 'undefined') return next;
  window.localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new Event('demo:change'));
  return next;
}

export function reset() {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(KEY);
    window.dispatchEvent(new Event('demo:change'));
  }
}

function patch(fn) {
  const s = read();
  const next = fn(s) || s;
  return write(next);
}

export function markFlow(key, done = true) {
  return patch((s) => {
    s.flows = { ...(s.flows || {}), [key]: done };
    return s;
  });
}

export const actions = {
  cardFeedback(id, type) {
    return patch((s) => {
      const c = s.cards.find((x) => x.id === id);
      if (c) c.feedback = type;
      markFlow('flow3');
      return s;
    });
  },
  generateCard() {
    return patch((s) => {
      const seed = Date.now();
      const fresh = generateCards({ count: 2, seed });
      s.cards = [...fresh, ...s.cards];
      markFlow('flow2');
      return s;
    });
  },
  addCardTpl(kind) {
    return patch((s) => {
      const fresh = generateCards({ count: 1, seed: Date.now(), kinds: [kind] });
      s.cards = [...fresh, ...s.cards];
      return s;
    });
  },
  addMemory(content, domain = 'work') {
    return patch((s) => {
      s.memories = [{ id: 'm' + Date.now(), domain, kind: 'preference', content, createdAt: new Date().toISOString().slice(0, 10) }, ...s.memories];
      markFlow('flow6');
      return s;
    });
  },
  addTask(title) {
    return patch((s) => {
      s.tasks = [{ id: 't' + Date.now(), title, status: 'queued', progress: 0, due: '未设定' }, ...s.tasks];
      markFlow('flow4');
      return s;
    });
  },
  toggleTask(id) {
    return patch((s) => {
      const t = s.tasks.find((x) => x.id === id);
      if (t) t.status = t.status === 'done' ? 'queued' : 'done';
      return s;
    });
  },
  addRoutine(title, schedule) {
    return patch((s) => {
      s.routines = [{ id: 'r' + Date.now(), title, schedule, status: 'active' }, ...s.routines];
      markFlow('flow7');
      return s;
    });
  },
  toggleRoutine(id) {
    return patch((s) => {
      const r = s.routines.find((x) => x.id === id);
      if (r) r.status = r.status === 'active' ? 'paused' : r.status === 'paused' ? 'active' : 'active';
      return s;
    });
  },
  upgrade(planId) {
    return patch((s) => {
      s.plan = planId;
      s.usage = { ...s.usage, remaining: Math.min(100, s.usage.remaining + 8), resetLeft: s.usage.resetLeft + 1 };
      markFlow('flow8');
      return s;
    });
  },
  toggleConnector(id) {
    return patch((s) => {
      const c = s.connectors.find((x) => x.id === id);
      if (c) c.status = c.status === 'connected' ? 'disconnected' : 'connected';
      return s;
    });
  },
  toggleChannel(id) {
    return patch((s) => {
      const c = s.channels.find((x) => x.id === id);
      if (c) c.status = c.status === 'connected' ? 'disconnected' : 'connected';
      return s;
    });
  },
  saveAgent(patchObj) {
    return patch((s) => {
      s.agent = { ...s.agent, ...patchObj };
      return s;
    });
  },
  finishOnboarding() {
    return patch((s) => {
      s.onboardingDone = true;
      markFlow('flow1');
      return s;
    });
  },
  importHealth() {
    return patch((s) => {
      s.healthImported = true;
      markFlow('flow5');
      return s;
    });
  },
  approve(ok) {
    return patch((s) => {
      s.lastApproval = ok ? 'approved' : 'rejected';
      markFlow('flow5');
      return s;
    });
  },
};

export function useDemo() {
  const [state, setState] = useState(() => seed());
  useEffect(() => {
    const sync = () => setState(read());
    sync();
    window.addEventListener('demo:change', sync);
    return () => window.removeEventListener('demo:change', sync);
  }, []);
  return [state, actions];
}

export function useUiState() {
  const [sp, setSp] = useState('normal');
  useEffect(() => {
    setSp(new URLSearchParams(window.location.search).get('state') || 'normal');
  }, []);
  return sp;
}

export const FLOWS = [
  { key: 'flow1', title: '① 首启引导', desc: '8 步引导 → 进入 Today', href: '/onboarding' },
  { key: 'flow2', title: '② 读报', desc: 'Today 页看卡片 → 点主按钮 → 追问', href: '/today' },
  { key: 'flow3', title: '③ 卡片反馈', desc: '点 👎 → 卡片变灰 → 下次不再出现同类', href: '/today' },
  { key: 'flow4', title: '④ 对话 + 工具 + 任务', desc: '聊天发消息 → 工具进度 → 创建任务', href: '/tasks' },
  { key: 'flow5', title: '⑤ 工具审批', desc: '高风险操作 → 审批卡 → 本次允许', href: '/today' },
  { key: 'flow6', title: '⑥ 记忆', desc: '聊天说偏好 → 记忆页出现 → 下次对话引用', href: '/memory' },
  { key: 'flow7', title: '⑦ 例程', desc: '新建"每天 9 点日报" → 列表出现', href: '/routines' },
  { key: 'flow8', title: '⑧ 订阅', desc: '选 Pro → 测试支付 → 用量变化', href: '/settings/subscription' },
];
