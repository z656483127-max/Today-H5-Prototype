// 技能清单读口（只读）：GET /api/tomorrow/skills
//
// 方式：owner 会话校验（readForOwner）后返回内置技能清单（id/名称/说明/参数/触发语）。
// 类型：{ object:'list', items:[{ object:'skill', id, name, category, description, whenToUse, examples, params, toolName }] }。
// 时间：每次请求即时读取声明表，不读历史、不落盘。
// 权重：清单很小（6 条），不涉及存储读取与模型调用；失败由 readForOwner 统一成错误信封。
// 呈现：前端“我能做这些”面板可直接渲染 items；对话里说需求即可触发同名技能。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { listSkills } from '@/server/tomorrow/contracts/skillsCatalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  return readForOwner(request, () => {
    const items = listSkills();
    return {
      object: 'list',
      items,
      count: items.length,
      note: '技能由 Tomorrow 内置：对话里直接说需求（如“帮我整理一份会议纪要：…”）即可触发，结果以结构化内容返回。',
    };
  });
}
