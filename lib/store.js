import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Explicit legacy path wins; a configured data root isolates both storage implementations.
const DATA_DIR = process.env.LEGACY_STORE_DIR || process.env.STORE_DATA_DIR || path.join(process.cwd(), '.data');
const FILE = path.join(DATA_DIR, 'store.json');

const DEFAULT_SETTINGS = {
  agentName: 'Tomorrow',
  userName: '你',
  model: 'deepseek-chat',
  briefTimes: ['08:50', '21:00'],
  briefKinds: ['weather', 'news', 'brief'],
  proactive: true,
  autoApproveLow: true,
};

function emptyStore() {
  return {
    settings: { ...DEFAULT_SETTINGS },
    memories: [],
    cards: [],
    batches: [],
    tasks: [],
    messages: [],
    feedback: [],
    usage: { turns: 0, tokensIn: 0, tokensOut: 0 },
  };
}

let cache = null;

export function load() {
  if (cache) return cache;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) {
    cache = emptyStore();
    save(cache);
  } else {
    try {
      cache = { ...emptyStore(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    } catch {
      cache = emptyStore();
    }
  }
  return cache;
}

export function save(store = cache) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  cache = store;
  fs.writeFileSync(FILE, JSON.stringify(store, null, 2), 'utf8');
  return store;
}

export function uid(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function now() {
  return new Date().toISOString();
}

export function addMemory(store, { content, domain = 'life', kind = 'fact', source = 'chat', confidence = 0.8 }) {
  if (!content || content.length < 2) return null;
  const norm = (x) => String(x).replace(/^(用户|我)/, '').replace(/[。！？，、：:；;\s]/g, '');
  const dup = store.memories.find((m) => m.content === content || norm(m.content) === norm(content));
  if (dup) return dup;
  const m = { id: uid('mem'), domain, kind, content, source, confidence, createdAt: now(), updatedAt: now() };
  store.memories.unshift(m);
  store.memories = store.memories.slice(0, 300);
  return m;
}

export function todayKey() {
  return new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD local
}

export function hhmm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
