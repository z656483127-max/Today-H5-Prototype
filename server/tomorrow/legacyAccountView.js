// P0 G1（ga-数据权限隐私一致性）：/api/users/me、/api/bff/profile、/api/agent、
// /api/pricing/status、/api/messages、/api/conversations/messages、/api/search 这批
// 遗留 M7 路由过去直接 readFileSync 固定 fixture，任一登录账号都会读到 george 的资料/
// 私聊/搜索记录。账号模式下它们没有可用的历史数据表，因此这里统一做两件事：
//   1) 只认服务端 session.actor；x-tomorrow-owner 仅用于发现串号（不一致即 403），
//      绝不参与数据选择（authenticateRequest 已内置 owner_mismatch）。
//   2) 账号模式返回由该 actor 派生的最小视图（自己的身份 / 空列表 / 中性套餐），
//      不再返回任何全局 fixture；demo 模式保持原 fixture 契约。
import { authenticateRequest, authnEnabled } from './authn/index.js';
import { accountByOwnerId, withAuthDatabase } from './authn/store.js';

const PRIVATE_HEADERS = Object.freeze({
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie, x-tomorrow-owner',
});

export function accountJson(body, status = 200) {
  return Response.json(body, { status, headers: PRIVATE_HEADERS });
}

// 返回 {demo:true}（demo 模式，调用方继续读 fixture）或 {response}（401/403/503），
// 或 {actor, username}（账号模式）。request 缺失时按未登录处理，避免路由被内部直接
// 调用时绕过鉴权。
export function legacyAccountActor(request) {
  if (!authnEnabled()) return { demo: true };
  if (!request || typeof request.headers?.get !== 'function') {
    return {
      response: accountJson(
        { object: 'error', code: 'authn.unauthorized', message: '未登录或会话已过期' },
        401,
      ),
    };
  }
  const session = authenticateRequest(request);
  if (!session.ok) {
    return {
      response: accountJson(
        {
          object: 'error',
          code: session.code || (session.status === 403 ? 'authn.owner_mismatch' : 'authn.unauthorized'),
          message: session.error || '未登录或会话已过期',
        },
        session.status || 401,
      ),
    };
  }
  return { actor: session.actor, username: session.username };
}

function accountRow(actor) {
  try {
    return withAuthDatabase(process.env, (db) => accountByOwnerId(db, actor), { readOnly: true });
  } catch {
    return null;
  }
}

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function actorIdentity({ actor, username }) {
  const row = accountRow(actor);
  const login = row?.username || username || actor;
  const preferredName = row?.display_name || login;
  const createdAt = iso(row?.created_at);
  const profile = {
    id: actor,
    preferredName,
    avatarUrl: null,
    occupation: 'other',
    gender: 'not_specified',
    createdAt,
    updatedAt: createdAt,
  };
  return {
    ownerId: actor,
    id: actor,
    preferredName,
    avatarUrl: null,
    occupation: 'other',
    gender: 'not_specified',
    createdAt,
    updatedAt: createdAt,
    profile,
    onboarding: { finished: false },
    defaultAgent: null,
    account: {
      email: null,
      identifier: login,
      role: row?.role || 'user',
      createdAt,
      membershipSlug: null,
    },
    pricingStatus: {
      plan: 'free',
      needsPlanSelection: false,
      subscriptionState: 'none',
      accessPhase: 'normal',
      serviceState: 'normal',
    },
  };
}

export function profileStats(identity) {
  return {
    ownerId: identity.ownerId,
    schemaVersion: 1,
    me: { id: identity.id, profile: identity.profile, onboarding: identity.onboarding },
    sections: { diaries: { items: [] }, devices: { items: [] } },
    counters: { skills: 0, connectors: 0, automations: 0, channels: 0 },
    degraded: [],
  };
}

export function agentProfile(identity) {
  return {
    ownerId: identity.ownerId,
    agentName: '',
    aboutMe: '',
    agentCharacter: '',
    userFacts: '',
    agentAvatarUrl: null,
    agentAvatarStatus: 'none',
    avatarStates: {},
    agentProfileUpdatedAt: null,
    userFactsUpdatedAt: null,
    updatedAt: null,
    skillsCount: 0,
    automationsCount: 0,
    connectorsCount: 0,
    channelsCount: 0,
  };
}

export function pricingStatus(identity) {
  return {
    ownerId: identity.ownerId,
    success: true,
    code: 'common.ok',
    message: 'OK',
    data: {
      status: {
        schemaVersion: 1,
        plan: 'free',
        subscriptionState: 'none',
        accessPhase: 'normal',
        accessSource: 'account',
        serviceState: 'normal',
        trialEndsAt: null,
        currentPeriodEndAt: null,
        entitlementEndsAt: null,
        subscriptionStore: null,
        graceEndsAt: null,
        display: { title: 'Free', subtitle: '' },
        usage: null,
        uiAvailability: {},
        modelOptions: null,
      },
    },
  };
}

export function messagesList(identity) {
  return { ownerId: identity.ownerId, object: 'list', data: [], total: 0, hasMore: false, nextCursor: null };
}

export function conversationsMessages(identity) {
  return {
    ownerId: identity.ownerId,
    success: true,
    code: 'common.ok',
    message: 'OK',
    data: { items: [], paging: { returned: 0, total: 0, hasMore: false, nextCursor: null } },
  };
}

export function searchResults(identity) {
  return {
    ownerId: identity.ownerId,
    success: true,
    code: 'common.ok',
    message: 'OK',
    data: { items: [], paging: { returned: 0, total: 0, hasMore: false, nextCursor: null } },
  };
}
