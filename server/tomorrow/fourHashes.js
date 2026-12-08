// A5 · 四哈希统一留痕（2026-12-02）
// 语义：数据改动留「内容 / 父版本 / 版本 / 审计」四类哈希，统一在本模块生成。
//   · contentHash 仅由 content 决定；parentHash 仅由 parentContent 决定（缺省/null = 创世哨兵，
//     空串 '' 是合法父内容且与创世可区分）；versionHash 仅由 version 决定；auditHash 仅由 actor+at 决定。
//   · parentHash 的定义 = 前版本 contentHash（同一内容哈希函数作用于父内容），因此链等式成立：
//     record[i].parentHash === record[i-1].contentHash。
//   · at 统一归一化为 ISO 8601 UTC 毫秒串参与哈希（epoch ms 与同刻 ISO 字符串同哈希），
//     非法/缺失一律拒绝，禁止 Date.now() 兜底。
// fail-closed：computeFourHashes / verifyHashChain 均不抛异常，显式返回 {ok:false, code, message}。
import { createHash } from 'node:crypto';

const SHA256_HEX = /^[0-9a-f]{64}$/;
export const FOUR_HASH_FIELDS = Object.freeze(['contentHash', 'parentHash', 'versionHash', 'auditHash']);

const sha256 = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex');
const hashContent = (content) => sha256('four-hashes|content|' + content);
const hashVersion = (version) => sha256('four-hashes|version|' + version);
const hashAudit = (actor, isoAt) => sha256('four-hashes|audit|' + actor + '|' + isoAt);

// 创世哨兵：确定性 64 hex；不等于空串父内容的 parentHash（后者 = hashContent('')）。
export const GENESIS_PARENT_HASH = sha256('four-hashes|genesis-parent');

const invalidInput = (message) => ({ ok: false, code: 'four_hashes.invalid_input', message });
const invalidRecord = (message) => ({ ok: false, code: 'four_hashes.invalid_record', message });

// at：有限数字 epoch ms 或可被 Date.parse 解析的字符串 → ISO 8601 UTC 毫秒串；其余 null（拒绝）。
function normalizeAt(at) {
  if (typeof at === 'number') return Number.isFinite(at) ? new Date(at).toISOString() : null;
  if (typeof at === 'string' && at.trim()) {
    const ms = Date.parse(at);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

function validActor(actor) {
  return typeof actor === 'string' && actor.trim().length > 0;
}

function validVersion(version) {
  return Number.isSafeInteger(version) && version >= 1;
}

// 纯函数：不读墙钟、不读写存储、不抛异常。
export function computeFourHashes(input) {
  try {
    const args = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!args) return invalidInput('入参必须是对象');
    const { content, parentContent, version, actor, at } = args;
    if (typeof content !== 'string') return invalidInput('content 必须是字符串');
    if (!validVersion(version)) return invalidInput('version 必须是 ≥1 的正整数');
    if (!validActor(actor)) return invalidInput('actor 必须是非空字符串');
    const isoAt = normalizeAt(at);
    if (isoAt === null) return invalidInput('at 必须是有限数字 epoch ms 或可解析的时间字符串');
    let parentHash;
    if (parentContent === undefined || parentContent === null) parentHash = GENESIS_PARENT_HASH;
    else if (typeof parentContent === 'string') parentHash = hashContent(parentContent);
    else return invalidInput('parentContent 必须是字符串或缺省/null');
    return {
      ok: true,
      hashes: {
        contentHash: hashContent(content),
        parentHash,
        versionHash: hashVersion(version),
        auditHash: hashAudit(actor, isoAt),
      },
    };
  } catch (error) {
    return invalidInput('四哈希计算失败：' + String((error && error.message) || error));
  }
}

function validHashes(hashes) {
  if (!hashes || typeof hashes !== 'object' || Array.isArray(hashes)) return false;
  return FOUR_HASH_FIELDS.every((field) => typeof hashes[field] === 'string' && SHA256_HEX.test(hashes[field]));
}

// 只读校验：重算四哈希并按 content → parent → version → audit 顺序逐项比较，第一处不匹配即定位。
// prevContent：缺省 → 跳过 parent 比较；null → 按「无父版本」校验；string → 该父版本内容。
export function verifyHashChain(input) {
  try {
    const args = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!args) return invalidRecord('入参必须是对象');
    const { record, prevContent } = args;
    if (!record || typeof record !== 'object' || Array.isArray(record)) return invalidRecord('record 必须是对象');
    const { content, version, actor, at, hashes } = record;
    if (typeof content !== 'string') return invalidRecord('record.content 必须是字符串');
    if (!validVersion(version)) return invalidRecord('record.version 必须是 ≥1 的正整数');
    if (!validActor(actor)) return invalidRecord('record.actor 必须是非空字符串');
    if (normalizeAt(at) === null) return invalidRecord('record.at 必须是有限数字 epoch ms 或可解析的时间字符串');
    if (!validHashes(hashes)) return invalidRecord('record.hashes 必须含四类 64 位小写 sha256 hex');
    if (prevContent !== undefined && prevContent !== null && typeof prevContent !== 'string') {
      return invalidRecord('prevContent 必须是字符串、null 或缺省');
    }
    const recomputed = computeFourHashes({
      content,
      parentContent: prevContent === undefined ? null : prevContent,
      version,
      actor,
      at,
    });
    if (!recomputed.ok) return invalidRecord('四哈希重算失败：' + recomputed.message);
    const expected = recomputed.hashes;
    if (hashes.contentHash !== expected.contentHash) return { ok: true, valid: false, brokenAt: 'content' };
    if (prevContent !== undefined && hashes.parentHash !== expected.parentHash) {
      return { ok: true, valid: false, brokenAt: 'parent' };
    }
    if (hashes.versionHash !== expected.versionHash) return { ok: true, valid: false, brokenAt: 'version' };
    if (hashes.auditHash !== expected.auditHash) return { ok: true, valid: false, brokenAt: 'audit' };
    return { ok: true, valid: true };
  } catch (error) {
    return invalidRecord('哈希链校验失败：' + String((error && error.message) || error));
  }
}

export const getGenesisParentHash = () => GENESIS_PARENT_HASH;
