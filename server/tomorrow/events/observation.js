import { createHash } from 'node:crypto';
import { EVIDENCE_TTL_MS } from '../evidenceChain.js';

// Existing producers pass either a source URL, one evidence object, or an array.
// Read exactly one alias so that forwarding the same batch twice does not count it twice.
function evidenceEntries(input) {
  const value = input.evidence ?? input.evidenceEntries ?? input.evidenceEntry ?? input.evidences
    ?? input.evidenceUrl ?? input.url ?? input.sourceUrl ?? input.source ?? input.sources
    ?? (input.sourceFingerprint ? { sourceFingerprint: input.sourceFingerprint } : null);
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function fingerprint(entry) {
  const url = typeof entry === 'string' ? entry : entry?.url ?? entry?.sourceUrl;
  let key;
  if (typeof url === 'string' && URL.canParse(url)) {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') key = 'url:' + parsed.href;
  }
  if (!key) {
    const id = entry?.sourceFingerprint ?? entry?.fingerprint;
    if (typeof id !== 'string' || !id.trim()) return null;
    key = 'source:' + id.trim();
  }
  return createHash('sha256').update(key).digest('hex');
}

function explicitExpiry(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) throw new RangeError('invalid freshUntil');
  return time;
}

export function eventObservation(input, recordedAt) {
  const entries = evidenceEntries(input);
  let expiry;
  if (input.freshUntil != null) {
    expiry = explicitExpiry(input.freshUntil);
  } else {
    for (const entry of entries) {
      if (entry?.freshUntil == null) continue;
      const time = explicitExpiry(entry.freshUntil);
      if (expiry === undefined || time > expiry) expiry = time;
    }
    expiry ??= new Date(recordedAt).getTime() + EVIDENCE_TTL_MS;
  }
  return {
    freshUntil: new Date(expiry).toISOString(),
    fingerprints: entries.map(fingerprint).filter(Boolean),
  };
}
