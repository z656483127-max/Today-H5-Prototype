// 聊天入口按账号鉴权，将轮次事件编码为 SSE。
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { chatAdmissionGate } from '@/server/tomorrow/chatGate';
import { beginChat } from '@/server/tomorrow/application/chat.js';
import { rememberChatResearchForArtifact } from '@/server/tomorrow/contracts/chatResearchRegistry';
import { recentChatMessages } from '@/server/tomorrow/application/messages';
import { duePlan } from '@/server/tomorrow/dueTime';
import { agentTaskService, agentTaskContextText, agentTasksEnabled } from '@/server/tomorrow/application/agentTasks.js';
import { attachToTurn, chatFilesContext } from '@/server/tomorrow/application/chatFiles.js';
import { detachEnabled, openRun, sseFrame } from '@/server/tomorrow/application/chatRuns.js';
import { selectRelevantMemoryRefs, resolveWorkLink, assignTaskProject, TASK_MEMORY_REFS_MAX } from '@/server/tomorrow/application/workMemoryLinks.js';
// R7 P1-A 活材料（A3）：默认模型材料路径 — 入口注入真实 owner 来源 brief；材料 markdown 轻量后处理（干净输入逐字不变）。
import { materialIntentOf } from '@/server/tomorrow/intentRouter.js';
import { buildMaterialBrief, tidyMaterialMarkdown, tidyMaterialMarkdownWithGaps, correctShanghaiWeekdays } from '@/server/tomorrow/generate/workPipeline.js';
import { chatSourceContext } from '@/server/tomorrow/application/tasks.js';
import { pendingReminderSources } from '@/server/tomorrow/application/cardTaskSync';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// 接缝①：dueAt 归一成 store 唯一接受的形状——有限 epoch ms 或 null。
// 工具契约给 ISO 字符串、技能给中文 when（“明天下午三点”）；中文时间走 dueOf 单一口径
// （dueTime.js），解不出时间就是 null（不硬掰、不编造）。
// DSH 2026-12-07 任务页精度：duePlan 同时产出 dueTime.js T1 的 precision（minute/slot/day/week），
// 随 dueAt 一起落库，任务页据此显示「全天/时段/具体时刻/周范围」而不是内部默认到点（09:00）。
function dueMetaOf(value, utterance) {
  const plan = duePlan(value, utterance);
  return { dueAt: plan && Number.isFinite(plan.dueAt) ? plan.dueAt : null, precision: (plan && plan.precision) || null };
}

export async function POST(req) {
  const session = ownerSession(req);
  if (!session.ok) return session.response;
  // 成本闸（2026-12-10 稳定性线）：每 actor 每分钟 N 轮 + 每业务日 token 预算。
  // 拒绝时返回 JSON 429（不是 SSE）：前端 apiStream 走 HTTP 失败分支，humanize 显示可读原因。
  const gate = chatAdmissionGate({ actor: session.actor });
  if (gate) {
    return Response.json(gate.body, { status: gate.status, headers: { ...session.headers, ...gate.headers } });
  }
  const parsed = await parseJsonObject(req);
  if (!parsed.ok) return Response.json({ ok: false, ...parsed.error }, { status: parsed.status, headers: session.headers });
  const failure = (code, message, status) => Response.json(
    { ok: false, object: 'error', code, message }, { status, headers: session.headers },
  );
  const { text, turnId, conversationId, noTools, thinking } = parsed.body;
  // R-01 配套（事件层 P1，2026-12-09）：语音轮标记字段合并后口径分叉——H5 实时语音
  // （public/tomorrow.html 的 apiStream 调用）传的是 legacy `channel:"voice"`，163 版把 API 名改成
  // `inputChannel:"voice"`；6-agent 合并时 route 只读 inputChannel → H5 的语音标记被丢掉，语音轮被记成 chat。
  // 这里两种名字都认（加性、非法值一律 chat，旧客户端零影响），保证事件层 channel=voice 真正可达。
  const sourceChannel = parsed.body.inputChannel === 'voice' || parsed.body.channel === 'voice' ? 'voice' : 'chat';
  // 对话附件（12-10，对齐 Today「附件先上传拿 fileRef，再随消息发」）：attachments=[fileId]，只发文件不打字时按「帮我看看这份文件」
  const attachIds = parsed.body.attachments;
  const hasAttach = Array.isArray(attachIds) && attachIds.length > 0;
  const said = typeof text === 'string' && !text.trim() && hasAttach ? '帮我看看这份文件' : text;
  if (typeof said !== 'string' || !said.trim() || said.length > 2000) {
    return failure('demo.invalid_input', 'text 需为1–2000字的非空文本', 400);
  }
  const attached = attachToTurn(session.actor, attachIds, conversationId);
  if (!attached.ok) return failure('chat_files.' + attached.code, attached.message || '附件不可用', attached.code === 'not_found' ? 404 : attached.code === 'storage_error' ? 503 : 400);
  if (turnId !== undefined && (typeof turnId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(turnId))) {
    return failure('messages.invalid_input', '轮次编号不合法', 400);
  }

  const abort = new AbortController();
  // E1 断线续传（TOMORROW_CHAT_DETACH=1，默认关）：生成不跟这次 HTTP 请求绑——客户端断线不取消这一轮，
  // 事件按序号进 runBuffer，客户端回来带序号续；「停止生成」走 /api/chat/runs/<turnId>/cancel。
  const detach = detachEnabled() && typeof turnId === 'string' && !!turnId;
  const signal = detach ? abort.signal : AbortSignal.any([req.signal, abort.signal]);
  // P0-1 写侧来源（R7.1，additive）：只读本轮真实上下文（会话/轮次/本轮用户消息 id；消息必须真实存在于 messages.json），
  // 查不到就不写、不编造；供 createTask/createRoutine 写 result/对象来源字段用。不改任何既有回执/工具行为。
  // 逻辑在 L4 application/tasks.js（chatSourceContext），入口层不直连 L3 messageStore。
  const sourceContextOf = (conversation, turn) => chatSourceContext(session.actor, { conversationId: conversation, turnId: turn, text: said });
  // 文档生成属 L4（documents service）：由入口（L5）注入给工具层，避免 L1/L2 跨级 import。
  const toolContext = {
    // 技能（skills）执行器需要 owner 作用域：每日复盘要读“这个人当天”的任务与记忆。
    // 其余工具忽略该字段；这里只加数据，不改既有工具行为。
    actor: session.actor,
    // 对话附件：本轮带的全文 + 本对话 24 小时内发过的开头（只进发给模型的副本；对话记录里只有「〔附件：…〕」那一行）
    attachments: (() => { try { return chatFilesContext(session.actor, conversationId, attached.files); } catch { return null; } })(),
    // 后台任务（AGENT-ROLES §9）：绑定本人 + 本对话（结果发回派活的这个对话）；开关关着时 enabled() 为假，主控看不到这组工具
    agentTasks: {
      enabled: () => agentTasksEnabled(process.env, session.actor),
      contextText: () => agentTaskContextText(session.actor),
      // P1-D：派后台任务时，从本轮原文/任务名/brief 做确定性的任务/项目上下文匹配并显式落盘（linkedTaskId/projectId/workLinkBasis）；
      // 歧义/短标题不猜（匹配规则见 workMemoryLinks.resolveWorkLink）；显式传了合法 taskId 才写 userTaskId=linkedTaskId。
      create: (input) => {
        const i = input && typeof input === 'object' ? input : {};
        let links = { taskId: null, projectId: null, taskLinkBasis: null };
        try {
          links = resolveWorkLink(session.actor, {
            text: [text, i.name, i.brief].filter((x) => typeof x === 'string' && x).join('\n'),
            taskId: i.taskId || i.linkedTaskId || i.userTaskId || null,
            projectId: i.projectId || null,
          });
        } catch { /* 关联解析失败不影响派活 */ }
        return agentTaskService().create({
          actor: session.actor, conversationId: conversationId || 'main', name: i.name, kind: i.kind, brief: i.brief, originTurnId: turnId || null,
          ...(links.taskId && i.userTaskId ? { userTaskId: links.taskId } : {}),
          ...(links.taskId ? { linkedTaskId: links.taskId } : {}),
          ...(links.projectId ? { projectId: links.projectId } : {}),
          ...(links.taskId && links.taskLinkBasis ? { workLinkBasis: links.taskLinkBasis } : {}),
        });
      },
      list: () => agentTaskService().list({ actor: session.actor, limit: 10 }),
      message: (input) => agentTaskService().message({ actor: session.actor, name: input && input.name, text: input && input.text }),
      stop: (input) => agentTaskService().stop({ actor: session.actor, name: input && input.name }),
    },
    // R7 P1-A 活材料：默认模型材料（提案/周报/方案/评审/复盘/可视化/照护清单…）的真实 owner 来源 brief。
    // L2 chat/reply 不直连 L4：由入口按 owner 现算并注入。只读本人 tasks/memories/events/projects/已有材料；
    // ≤12 条、写入前脱敏、只取与这件事主题相关的；另有 docId 版本清单供“更新/换一版”。读取失败返回空 brief（不编）。
    materialContext: ({ text: mText, formatHint, revision } = {}) => {
      try {
        const r = buildMaterialBrief(session.actor, {
          text: (typeof mText === 'string' && mText.trim()) ? mText : (text || said || ''),
          nowMs: Date.now(),
          formatHint: formatHint || null,
          conversationId: conversationId || 'main',
          revision: revision === true,
        });
        if (r && r.revisionArtifact) {
          toolContext.__revisionArtifact = r.revisionArtifact;
          const oldSrc = Array.isArray(r.revisionArtifact.sources) ? r.revisionArtifact.sources : [];
          // 旧产物来源是 artifact 形状（label/source）；研究/参考来源/registry 要 title/site/host 形状；两种键都带，兼容兜底与登记。
          const mapped = oldSrc.map((s) => ({ ...s, title: s.title || s.label || s.source || '来源', site: s.site || s.source || '', host: s.host || '', label: s.label || s.title || s.source || '来源' }));
          if (mapped.length) {
            const state = { attempted: true, ok: true, gaps: [], count: mapped.length };
            toolContext.__researchSources = mapped;
            toolContext.__researchState = state;
            if (toolContext.__researchShare) { toolContext.__researchShare.sources = mapped; toolContext.__researchShare.state = state; }
            try {
              rememberChatResearchForArtifact({ actor: session.actor, turnId: turnId || null, conversationId: conversationId || null, userText: String(mText || ''), research: { ok: true, sources: mapped, gaps: [], queries: [], rounds: 0, primaryCount: mapped.length, otherCount: 0, readCount: 0, primaryReadCount: 0, limited: false, topicKind: 'ai', topic: '', topicLabel: '', date: '', dateLabel: '' } });
            } catch { /* ignore */ }
          }
        }
        return r && typeof r.block === 'string' ? r.block : '';
      } catch { return ''; }
    },
    // 接缝②：文档统一走受控产物层（generate/service.generateArtifact）——owner 内容寻址落盘
    // （data/artifacts/<ownerKey>/<hash>），下载走 /api/generate/v1/artifacts/<hash>（owner 会话鉴权）。
    // 不再返回只活在内存里的 buffer；聊天文档生成是已上线入口，不随 GENERATE_BYPASS 特性开关
    // 启停（开关只管理独立 generate 特性），所以这里只在本调用内强制持久化开关。
    generateDocument: async (input) => {
      try {
        const { generateArtifact, readArtifact, chatArtifactEnv } = await import('@/server/tomorrow/generate/service');
        // R7 P1-A / R7.1：默认模型材料 markdown 轻量后处理 + D5 缺口集中（≤3「需要你确认」、去空表/逐格待补、去空节）。
        // 干净输入逐字不变（R3 hash 不回归）；材料标题/正文星期按 Asia/Shanghai 校正（2026-12-15=周二）。
        const nowMs = Date.now();
        const askedMaterial = materialIntentOf((typeof text === 'string' && text.trim()) ? text : (typeof said === 'string' ? said : ''));
        const rawTitle = (input && input.title) || '';
        // R7.2 QA：星期校正不依赖「材料意图」识别——『整理今天的安排』也会生成 docx；对所有文档标题/正文统一校正。
        const title = correctShanghaiWeekdays(rawTitle, nowMs);
    // R7.1 D5 只约束“给客户看的版本”：严格缺口整理（删空表/占位段→≤3需确认）只用于客户版；
    // 周报模板/内部提案等保留原有结构（填充表格/五段骨架），避免把可填模板/真实表格行当占位删掉（V1 R7.1 待确认 S1）。
    const materialText = (typeof text === 'string' && text.trim()) ? text : (typeof said === 'string' ? said : '');
    const customerFacing = askedMaterial && /客户版|客户看的|给客户看|给客户看的|客户版本|对外版|对外的版本/.test(String(materialText || ''));
    const tidyRes = askedMaterial
      ? (customerFacing
        ? tidyMaterialMarkdownWithGaps(input && input.markdown, { title })
        : { markdown: tidyMaterialMarkdown(input && input.markdown, { title }), gaps: [] })
      : { markdown: input && input.markdown, gaps: [] };
        const rawMd = askedMaterial ? tidyRes.markdown : (input && input.markdown);
        const md = typeof rawMd === 'string' ? correctShanghaiWeekdays(rawMd, nowMs) : rawMd;
        const gapsOut = askedMaterial ? (tidyRes.gaps || []).slice(0, 3) : [];
        try { if (toolContext) toolContext.__lastMaterialGaps = gapsOut.length; } catch { /* 仅用于收尾对账 */ }
        const result = await generateArtifact({
          format: input && input.format,
          payload: { title, markdown: md },
          labels: { kind: 'unknown' },
          owner: session.actor,
          source: 'chat.document',
          turnId: turnId ?? null,
          nowMs,
        }, { env: chatArtifactEnv() });
        if (!result.ok) return result;
        // 写后读回：下载链接必须真实可用——持久化/校验失败一律报失败，绝不显示“可下载”。
        const saved = readArtifact(session.actor, result.artifact.hash);
        if (!saved.ok) return saved;
        // S5（加性）：生成成功后归并为文档实体（同标题=新版本），失败不阻断文件返回
        let entity = null;
        if (process.env.TOMORROW_DOC_ENTITY !== '0') {
          try {
            const { persistToEntity } = await import('@/server/tomorrow/documents/entityService');
            const e = persistToEntity({
              owner: session.actor,
              format: input && input.format,
              title,
              artifactHash: saved.artifact.hash,
              filename: saved.meta.filename,
              docId: (input && input.docId) || null,
            });
            if (e && e.ok) entity = { docId: e.docId, version: e.version };
            else console.warn('[chat] doc.entity_failed:', JSON.stringify({ code: e && e.code, message: e && e.message }));
          } catch (e) {
            console.warn('[chat] doc.entity_failed:', String((e && e.message) || e).slice(0, 120));
          }
        }
        const receipt = {
          ok: true,
          filename: saved.meta.filename,
          mime: saved.artifact.mime,
          buffer: saved.buffer,
          size: saved.meta.bytes,
          hash: saved.artifact.hash,
          downloadUrl: saved.artifact.downloadUrl,
          previewUrl: saved.artifact.previewUrl,
          ...(gapsOut.length ? { gaps: gapsOut, gapCount: gapsOut.length } : {}),
          ...(entity ? { docId: entity.docId, docVersion: entity.version } : {}),
        };
        // R3（2026-12-15）：聊天成功生成文档后登记进 work-artifacts（与任务面板/规则产物同一登记表/读口）。
        // 只增登记：不改回执/SSE/下载链接；关联用 resolveWorkLink 口径（显式 id/唯一任务标题/唯一项目名，不猜），
        // 登记或关联失败 fail-open（console.warn），不阻断文件返回。旧文档不回填（只在此新生成成功路径）。
        try {
          const { registerChatArtifact } = await import('@/server/tomorrow/application/chatArtifactRegistry');
          const reg = registerChatArtifact({
            actor: session.actor,
            kind: 'document',
            source: 'chat.document',
            hash: saved.artifact.hash,
            title,
            filename: saved.meta.filename,
            downloadUrl: saved.artifact.downloadUrl,
            previewUrl: saved.artifact.previewUrl || null,
            docId: entity ? entity.docId : null,
            docVersion: entity ? entity.version : null,
            gaps: gapsOut,
            conversationId: (typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : 'main'),
            turnId: turnId ?? null,
            userText: (typeof text === 'string' && text.trim() ? text : said) || '',
            taskId: (input && (input.taskId || input.linkedTaskId)) || null,
            projectId: (input && input.projectId) || null,
            revisionMarkdown: typeof md === 'string' ? md : '',
            nowMs: Date.now(),
          });
          if (!reg || reg.ok !== true) {
            console.warn('[chat] artifact.register_failed:', JSON.stringify({ kind: 'document', hash: saved.artifact.hash, code: reg && reg.code }));
          }
        } catch (e) {
          console.warn('[chat] artifact.register_failed:', String((e && e.message) || e).slice(0, 160));
        }
        return receipt;
      } catch (e) {
        return { ok: false, code: 'documents.render_failed', message: String((e && e.message) || e).slice(0, 200) };
      }
    },
    // task_create 工具写正式任务存储（owner 域 SQLite/JSON），不能写 legacy store——
    // 否则回复说「建好了」但任务页读不到（两套存储不通）。
    createTask: async (input) => {
      // 写入成功后的证据（id/taskId/title/status）。一旦任务本体已落库，后续 due 写入/收尾即使
      // 失败或抛错，也必须把这份证据带回给调用方（Skills 据此判 partial，不再当成“没建成”重写）。
      let writtenTask = null;
      try {
        const { storeForOwner } = await import('@/server/tomorrow/application/persistence');
        const store = storeForOwner(session.actor);
        const title = String((input && input.title) || '未命名任务').slice(0, 120);
        // P1-D：chat 里建的任务带 conversationId（真实上下文；让 taskWork 的 conversationId 口径 / agentTask 关联可用）。
        const taskConversationId = typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim().slice(0, 100) : null;
        // P0-1：来源上下文（真实 conversation/message/turn；调用方显式给的 source 字段优先，如 rule 路径的 sourceKind:'rule'）。
        const inputSource = input && input.source && typeof input.source === 'object' && !Array.isArray(input.source) ? input.source : {};
        const taskSource = { sourceKind: 'tool', sourceBasis: 'chat_user_statement', ...sourceContextOf(taskConversationId || 'main', turnId), ...inputSource };
        /* P0 修复（GAP 实测）：sqlite 的 tasks.create 要 id/name，只传 title 会报
           "Provided value cannot be bound to SQLite parameter 1"。三个键都给，兼容两种 schema。 */
        const taskId = 'task-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
        const created = store.tasks.create({
          id: taskId,
          taskId: taskId,
          name: title,
          title: title,
          status: 'queued',
          taskType: 'plan',
          source: 'tool',
          sourceKind: 'chat',
          ...(taskConversationId ? { conversationId: taskConversationId } : {}),
          createdAt: new Date().toISOString(),
        });
        if (!created || created.ok === false) {
          // 积压上游信封：超限（queue_capacity_exceeded）等存储拒绝必须显式反馈给用户/模型，
          // 透传真实原因并带上稳定 code——绝不静默（「建好了」假成功或笼统吞因都不允许）。
          return { ok: false, code: (created && created.code) || 'task.create_failed', message: String((created && (created.error || created.message)) || '任务存储不可用') };
        }
        writtenTask = { id: taskId, taskId: taskId, title: title, status: 'queued' };
        /* 接缝①：dueAt + 精度（dueTime.js T1 precision）必须真正落到任务。tasks.create 的 INSERT
           不含 due_at 列（JSON 后端同样不带），唯一写入口是 tasks.update，且只收有限 epoch ms / null
           与四值精度——先归一再 update，写失败如实失败，绝不“回复说建好了、时间却没存上”。 */
        const dueMeta = dueMetaOf(input && input.dueAt, text);
        if ((dueMeta.dueAt !== null || dueMeta.precision !== null) && typeof store.tasks.update === 'function') {
          const updated = store.tasks.update(taskId, { dueAt: dueMeta.dueAt, duePrecision: dueMeta.precision });
          if (!updated || updated.ok === false) {
            // 任务本体已在库：补 created/task 证据（ok 仍为 false、message 逐字不变），避免被当成未创建而重写。
            return {
              ok: false,
              created: true,
              task: writtenTask,
              message: '任务已创建，但截止时间没写进任务：' + String((updated && (updated.error || updated.message)) || '写入失败'),
            };
          }
        }
        /* P1-D（记忆 ↔ 工作 写入侧链接）：用本轮原文（其次任务标题）检索本人当前生效记忆 topN（≤3，排除污染/失效/taboo），
           把 factId 列表与明细落盘到任务收口结果 result.memoryRefs / result.memoryLinks；noMemory 轮不写。
           检索/关联失败不阻断建任务（如实留空，不猜）。 */
        let memoryLinks = [];
        try {
          if (parsed.body.noMemory !== true) {
            memoryLinks = selectRelevantMemoryRefs(session.actor, { query: text, limit: TASK_MEMORY_REFS_MAX });
            if (!memoryLinks.length) memoryLinks = selectRelevantMemoryRefs(session.actor, { query: title, limit: TASK_MEMORY_REFS_MAX });
          }
        } catch { memoryLinks = []; }
        // P1-D：任务归属项目——仅当原文/标题里完整出现唯一项目名时挂靠（不按任务标题反推，避免把新任务错挂到别的项目）。
        try {
          const link = resolveWorkLink(session.actor, { text: [text, title].filter(Boolean).join('\n'), allowTaskMatch: false });
          if (link.projectId) assignTaskProject(session.actor, taskId, link.projectId);
        } catch { /* 项目关联失败不影响建任务 */ }
        // 没有要执行的整理步骤：直接收口为已记下，任务页不再永远「排队中」（收口失败不影响已建成）
        try {
          const { settleChatTask, dueProvenance } = await import('@/server/tomorrow/application/tasks');
          // 修复：原先引用未定义的 dueMs（ReferenceError 被 catch 吞掉，收口永远不执行）
          const dueMs = dueMeta.dueAt;
          await settleChatTask(store, taskId, title, {
            actor: session.actor,
            source: taskSource,
            duePrecision: dueMs === null ? null : dueProvenance(text, dueMs), dueFor: dueMs,
            memoryRefs: memoryLinks.map((x) => x.factId), memoryLinks,
          });
        } catch { /* 留在 queued，下次仍可见 */ }
        let task = null;
        try { task = typeof store.tasks.get === 'function' ? store.tasks.get(taskId) : null; } catch { task = null; }
        return { ok: true, task: task || { id: taskId, title, status: 'queued', dueAt: dueMeta.dueAt, duePrecision: dueMeta.precision } };
      } catch (e) {
        // 写入成功后才抛的异常（如 due 归一/update 抛错、收尾异常）：同样带回已在库证据。
        if (writtenTask) return { ok: false, created: true, task: writtenTask, message: String((e && e.message) || e) };
        return { ok: false, message: String((e && e.message) || e) };
      }
    },
    // 聊天里说「X 办完了」→ 按名字把未完成任务里唯一对上的那件标完成（cc 2026-12-06 更新刀）
    completeTask: async (input) => {
      const { completeTaskByName } = await import('@/server/tomorrow/application/cardTaskSync');
      return completeTaskByName(session.actor, input && input.name);
    },
    // Q2（cc 2026-12-07，按 Today）：聊天里取消 / 改时间，同样按名字唯一对上才动
    // 收敛 T5（12-19）：回复说「到点会提醒你」时，收尾对账用（只读计数，同步；读失败返回 null 不下结论）
    pendingReminders: () => pendingReminderSources(session.actor),
    // 收敛 T2（12-19）：任务清单对不上时再到日程提醒里对（「刚才那个提醒取消吧」「改成11点」）
    cancelTask: async (input) => {
      const { cancelByName } = await import('@/server/tomorrow/application/cardTaskSync');
      return cancelByName(session.actor, input && input.name);
    },
    rescheduleTask: async (input) => {
      const { rescheduleByName } = await import('@/server/tomorrow/application/cardTaskSync');
      return rescheduleByName(session.actor, input && input.name, input && input.dueAt);
    },
    // 接缝②：可视化页不再写 public/downloads（公开路径：middleware 免登录 + 自定义 server 直读），
    // 统一走受控产物层：owner 内容寻址落盘，链接仍可直接点开（受控产物层内联预览），
    // 匿名/他人账号访问一律被 owner 会话校验拦下。
    generateVisual: async (input) => {
      try {
        const { renderVisualHtml, visualFileName } = await import('@/server/tomorrow/documents/htmlVisual.js');
        const { persistChatArtifact } = await import('@/server/tomorrow/generate/service');
        // R7.1：可视化页 markdown 同样后处理（D5 缺口集中≤3 + 去逐格待补/空表；星期按 Asia/Shanghai）。
        // 干净输入逐字不变；指纹/登记/回执口径不变。
        const nowMs = Date.now();
        const askedMaterial = materialIntentOf((typeof text === 'string' && text.trim()) ? text : (typeof said === 'string' ? said : ''));
        const rawTitle = (input && input.title) || '';
        const title = correctShanghaiWeekdays(rawTitle, nowMs);
        const subTitle = (input && input.subtitle) || '';
    const materialText2 = (typeof text === 'string' && text.trim()) ? text : (typeof said === 'string' ? said : '');
    const customerFacing2 = askedMaterial && /客户版|客户看的|给客户看|给客户看的|客户版本|对外版|对外的版本/.test(String(materialText2 || ''));
    const tidyRes = askedMaterial
      ? (customerFacing2
        ? tidyMaterialMarkdownWithGaps(input && input.markdown, { title })
        : { markdown: tidyMaterialMarkdown(input && input.markdown, { title }), gaps: [] })
      : { markdown: input && input.markdown, gaps: [] };
        const rawMd = askedMaterial ? tidyRes.markdown : (input && input.markdown);
        const md = typeof rawMd === 'string' ? correctShanghaiWeekdays(rawMd, nowMs) : rawMd;
        const gapsOut = askedMaterial ? (tidyRes.gaps || []).slice(0, 3) : [];
        try { if (toolContext) toolContext.__lastMaterialGaps = gapsOut.length; } catch { /* 仅用于收尾对账 */ }
        const visualInput = (input && typeof input === 'object')
          ? { ...input, title, subtitle: correctShanghaiWeekdays(subTitle, nowMs), markdown: md } : input;
        const html = renderVisualHtml(visualInput || {});
        const filename = visualFileName(askedMaterial ? title : rawTitle);
        const saved = persistChatArtifact({
          owner: session.actor,
          source: 'chat.visual',
          mime: 'text/html',
          filename,
          bytes: Buffer.from(html, 'utf8'),
          turnId: turnId ?? null,
          nowMs,
        });
        if (!saved.ok) return { ok: false, code: 'visual.render_failed', message: saved.message || '页面生成失败' };
        const receipt = {
          ok: true,
          filename,
          url: '/api/generate/v1/artifacts/' + saved.artifact.hash,
          downloadUrl: saved.artifact.downloadUrl,
          size: saved.meta.bytes,
          hash: saved.artifact.hash,
          ...(gapsOut.length ? { gaps: gapsOut, gapCount: gapsOut.length } : {}),
        };
        // R3（2026-12-15）：聊天成功生成可视化页面后登记进 work-artifacts（同 generateDocument 口径）。
        // 关联用本轮原文（resolveWorkLink，不猜）；visual HTML 每次含生成时间/hash 不稳定 → 登记幂等键用输入内容指纹，
        // 同一页面重试只保留一条；登记失败 fail-open，不改回执/URL/预览。
        try {
          const { registerChatArtifact } = await import('@/server/tomorrow/application/chatArtifactRegistry');
          const reg = registerChatArtifact({
            actor: session.actor,
            kind: 'visual',
            source: 'chat.visual',
            hash: saved.artifact.hash,
            title,
            filename,
            downloadUrl: saved.artifact.downloadUrl,
            previewUrl: receipt.url,
            conversationId: (typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : 'main'),
            turnId: turnId ?? null,
            userText: (typeof text === 'string' && text.trim() ? text : said) || '',
            taskId: (input && (input.taskId || input.linkedTaskId)) || null,
            projectId: (input && input.projectId) || null,
            gaps: gapsOut,
            content: {
              title,
              subtitle: (visualInput && visualInput.subtitle) || '',
              markdown: (visualInput && visualInput.markdown) || '',
            },
            revisionMarkdown: (visualInput && typeof visualInput.markdown === 'string') ? visualInput.markdown : '',
            nowMs: Date.now(),
          });
          if (!reg || reg.ok !== true) {
            console.warn('[chat] artifact.register_failed:', JSON.stringify({ kind: 'visual', hash: saved.artifact.hash, code: reg && reg.code }));
          }
        } catch (e) {
          console.warn('[chat] artifact.register_failed:', String((e && e.message) || e).slice(0, 160));
        }
        return receipt;
      } catch (e) {
        return { ok: false, code: 'visual.render_failed', message: String((e && e.message) || e) };
      }
    },
    // 2026-12-14 工作闭环：日程/提醒、定时例程、结构化产物（工具执行器注入；落库走 application/generate 服务，
    // 与应用路由同一套幂等/归属/回执口径；失败如实返回 code）。
    createEvent: async (input) => {
      try {
        const { createEventFromTool } = await import('@/server/tomorrow/application/workActions');
        return createEventFromTool({ actor: session.actor, input,
          context: { ...sourceContextOf(conversationId || 'main', turnId), sourceKind: 'tool', sourceBasis: 'chat_user_statement' } });
      } catch (e) { return { ok: false, code: 'event.create_failed', message: String((e && e.message) || e).slice(0, 200) }; }
    },
    createRoutine: async (input) => {
      try {
        const { createRoutineFromTool } = await import('@/server/tomorrow/application/workActions');
        return createRoutineFromTool({ actor: session.actor, input, context: { ...sourceContextOf(conversationId || 'main', turnId), sourceKind: 'tool', sourceBasis: 'chat_user_statement' } });
      } catch (e) { return { ok: false, code: 'routine.create_failed', message: String((e && e.message) || e).slice(0, 200) }; }
    },
    generateWorkArtifact: async (input) => {
      try {
        const { generateWorkArtifact } = await import('@/server/tomorrow/generate/workPipeline');
        return await generateWorkArtifact({
          actor: session.actor,
          request: {
            ...(input || {}),
            conversationId: input && input.conversationId ? input.conversationId : (conversationId || 'main'),
            // P1-D：本轮原文仅供管线做确定性任务/项目上下文匹配（不落库）；命中依据写 taskLinkBasis/projectLinkBasis。
            userText: (typeof text === 'string' && text.trim() ? text : said).slice(0, 2000),
          },
        });
      } catch (e) { return { ok: false, code: 'artifact.failed', message: String((e && e.message) || e).slice(0, 200) }; }
    },
    // 工作闭环确定性执行器（Event/Routine/显式禁忌）：由入口注入给 L2 chat/reply（避免 L2→L4 跨层 import）。
    runWorkAction: async ({ kind, text, formatHint = null, conversationId = null, turnId = null, followup = null, eventId = null, routineId = null, schedule = null } = {}) => {
      try {
        const mod = await import('@/server/tomorrow/application/workActions');
        // R10.2：例程改时间（确定性；只改 schedule，保留 title/action/enabled；旧的一次性任务不走这里）。
        if (kind === 'routine_update') {
          if (!routineId || !schedule || typeof schedule !== 'object' || Array.isArray(schedule)) return { ok: false, code: 'routine.invalid_input', message: '没找到要改的例程，稍后再试' };
          const { updateRoutine } = await import('@/server/tomorrow/routines/service');
          const upd = updateRoutine(session.actor, String(routineId), { schedule });
          if (!upd || upd.status >= 400 || !upd.body || !upd.body.routine) return { ok: false, code: (upd && upd.body && upd.body.code) || 'routine.update_failed', message: (upd && upd.body && upd.body.message) || '例程没改成，稍后再试' };
          const routine = upd.body.routine;
          return { ok: true, routine, events: [{ event: 'routine.created', data: { object: 'routine', routine } }] };
        }
        // 第五轮 P0-R1（2026-12-14）：显式待办句（ak7-task-explicit）走确定性建任务，不等模型自由裁量。
        // 复用同一个 toolContext.createTask（due/项目/memoryRefs/settle 全一致）；幂等/诚实失败在 chatTasks 内。
        if (kind === 'task') {
          const { performDeterministicChatTask } = await import('@/server/tomorrow/application/chatTasks');
          return await performDeterministicChatTask({
            actor: session.actor, text, nowMs: Date.now(),
            conversationId: conversationId || 'main', turnId: turnId || null,
            createTask: toolContext.createTask,
          });
        }
        if (kind === 'taboo') return mod.applyExplicitTaboo({ actor: session.actor, text, nowMs: Date.now() });
        if (kind === 'artifact') return mod.performArtifactFromText({ actor: session.actor, text, formatHint, nowMs: Date.now(), conversationId: conversationId || null, turnId: turnId || null });
        if (kind === 'followup') return mod.applyFollowupReply({ actor: session.actor, text, followup, eventId, conversationId: conversationId || 'main', nowMs: Date.now() });
        if (kind === 'past') return mod.performPast({ actor: session.actor, text, nowMs: Date.now() });
        return mod.performWorkAction({ actor: session.actor, kind, text, nowMs: Date.now(), conversationId, turnId,
          source: kind === 'routine' ? { ...sourceContextOf(conversationId || 'main', turnId), sourceKind: 'rule', sourceBasis: 'deterministic_user_statement' } : null });
      } catch (e) { return { ok: false, code: 'work.failed', message: String((e && e.message) || e).slice(0, 200) }; }
    },
    // 11b QA 卡 v2（工具路径注入，QA_CARD_V2=1 才生效）：
    //   qaCardV2() —— 开关口径（工具层据此走 v2 规范化）；
    //   recordAsk() —— L4 编排：规范化 + 服务端 askId + 落 pending 记录（存储失败返回 ok:false，不阻断提问展示）。
    qaCardV2: () => {
      try {
        return process.env.QA_CARD_V2 === '1';
      } catch (_) { return false; }
    },
    recordAsk: async (ask) => {
      try {
        const { recordAsk } = await import('@/server/tomorrow/application/asks');
        return recordAsk({ actor: session.actor, conversationId: conversationId || 'main', input: ask });
      } catch (e) {
        return { ok: false, code: 'ask.storage_error', message: String((e && e.message) || e).slice(0, 200) };
      }
    },
  };
  // R10.0：上下文提醒指代（「那你记得到时候提醒我」）要用本会话最近原始消息（含 ts）；beginChat 前读，不含本轮。
  try {
    toolContext.recentMessages = recentChatMessages({ actor: session.actor, conversationId: conversationId || 'main', limit: 12 });
  } catch { toolContext.recentMessages = []; }
  // R10.2：上下文例程改时间（「改成九点吧」）需要当前 owner 的例程列表；只读、fail-open。
  try {
    const { listRoutines } = await import('@/server/tomorrow/routines/service');
    const routinesRead = listRoutines(session.actor);
    toolContext.routines = routinesRead && routinesRead.status === 200 && routinesRead.body && Array.isArray(routinesRead.body.items) ? routinesRead.body.items : [];
  } catch { toolContext.routines = []; }
  const turn = beginChat({ actor: session.actor, text: said.trim() + (attached.markers ? '\n' + attached.markers : ''), turnId, conversationId, noTools: noTools === true, signal, thinking: thinking === false ? false : undefined, inputChannel: sourceChannel, noMemory: parsed.body.noMemory === true }, toolContext);
  if (!turn.ok) return failure(turn.code, turn.message, turn.status);
  // 12 SSE 心跳：流存活期间每 15s 发一帧 heartbeat 保活（运输层帧，不进入对话事件序列）。
  //   - 只新增帧、不改既有事件（turn.started/message.delta/turn.completed/emotion.updated 等）的
  //     字段集与相对顺序——冻结契约 ds-wire-e1 第 5 组的既有结构护栏不受影响；
  //   - 短流（< 心跳间隔，如冻结反例的即时替身回复）不产生任何 heartbeat 帧；
  //   - 前端 sseConsume 对未知事件类型忽略（public/tomorrow.html 既有行为），无需前端改动；
  //   - 帧格式与既有分块同构：event: heartbeat\ndata: {"t":<epoch ms>}\n\n（data 单行合法 JSON）；
  //   - SSE_HEARTBEAT_MS 仅供测试/运维调参（缺省 15000，即生产默认 15s；钳制 200ms–60s）。
  const heartbeatMs = Math.min(Math.max(Number(process.env.SSE_HEARTBEAT_MS) || 15000, 200), 60000);
  const encoder = new TextEncoder();
  if (detach) return detachedResponse({ turn, actor: session.actor, runId: turnId, abort, heartbeatMs, encoder, headers: session.headers });
  const stream = new ReadableStream({
    async start(controller) {
      const heartbeat = setInterval(() => {
        if (signal.aborted) return;
        try {
          controller.enqueue(encoder.encode('event: heartbeat\ndata: ' + JSON.stringify({ t: Date.now() }) + '\n\n'));
        } catch { /* 流已关闭/断开：心跳只作保活，绝不影响任何既有事件 */ }
      }, heartbeatMs);
      try {
        await turn.run((event, data) => {
          controller.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'));
        });
      } finally {
        clearInterval(heartbeat);
        try { controller.close(); } catch { /* The reader disconnected. */ }
      }
    },
    cancel() { abort.abort(); },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      Vary: 'x-p5-session',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

// E1 断线续传：生成在后台跑完（不跟请求生死），事件带序号（SSE id）写进 runBuffer；
// 这个请求只是第一位「观众」——它断了，生成照跑；客户端用 /api/chat/runs/<turnId>/events?after=<序号> 续看。
function detachedResponse({ turn, actor, runId, abort, heartbeatMs, encoder, headers }) {
  const run = openRun({ actor, runId, abort });
  let live = null; // 当前这个请求的 controller；断线后置空
  let heartbeat = null;
  const write = (text) => { if (!live) return; try { live.enqueue(encoder.encode(text)); } catch { live = null; } };
  // 生成本身不 await 在流的 start 里：请求断了也继续跑到底
  const done = Promise.resolve().then(() => turn.run((event, data) => { const seq = run.push(event, data); write(sseFrame({ seq, event, data })); }))
    .catch((error) => {
      const data = { ok: false, code: 'chat.run_failed', message: String((error && error.message) || error).slice(0, 200), retryable: true };
      write(sseFrame({ seq: run.push('turn.failed', data), event: 'turn.failed', data }));
    })
    .finally(() => {
      run.close();
      if (heartbeat) clearInterval(heartbeat);
      if (live) { try { live.close(); } catch { /* reader gone */ } live = null; }
    });
  const stream = new ReadableStream({
    start(controller) {
      live = controller;
      heartbeat = setInterval(() => write('event: heartbeat\ndata: ' + JSON.stringify({ t: Date.now() }) + '\n\n'), heartbeatMs);
      return done.then(() => {});
    },
    cancel() { live = null; if (heartbeat) clearInterval(heartbeat); }, // 断线 ≠ 停止：不 abort
  });
  return new Response(stream, {
    headers: {
      ...headers,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      Vary: 'x-p5-session',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Run-Resume': '/api/chat/runs/' + encodeURIComponent(runId),
    },
  });
}
