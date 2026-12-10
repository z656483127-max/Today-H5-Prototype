import { Action, defineManifest, defineSlots, useResolvedSlots } from '@tomorrow/tck';
import { MessageCircleQuestion } from 'lucide-react';

const slots = defineSlots({
  actions: { defaultValue: [{
    id: 'continue', label: '接着把抬头定下来', action: 'chat.composer.fill',
    payload: { text: '接着 12 月 3 日聊的报销：发票抬头到底开公司全称还是分公司？请对比两种开法对报销流程和税务的影响，给出建议。' },
    variant: 'primary', color: 'sky',
  }] },
  updatedAt: { defaultValue: null },
});

export const manifest = defineManifest({
  type: 'feed', layout: 'auto-height', id: 'sample.followup', name: '报销抬头还没定，周五前要交',
  version: '0.1.0', summary: '12 月 3 日问过报销发票抬头，聊到一半没定论；你说周五前要交报销单。', slots,
});

export const referenceText = `# 报销抬头还没定，周五前要交
- 12 月 3 日问过发票抬头开公司全称还是分公司
- 对话没有得出结论
- 你提到周五前要交报销单
- 结论：截止前两天，值得先把抬头定下来`;

const POINTS = [['12/3', '问过抬头开法，没定论'], ['周五', '报销单截止']];

export default function Card() {
  const { actions } = useResolvedSlots(slots);
  return (
    <div className="flex size-full flex-col p-4 text-[13px] tck-coarse:text-[16px]">
      <header className="mb-2.5 flex items-center gap-1.5">
        <MessageCircleQuestion aria-hidden="true" className="size-3.5 text-zinc-400" strokeWidth={2.25} />
        <span className="text-[12px] font-medium text-zinc-500 dark:text-zinc-400">没聊完 · 报销</span>
      </header>
      <h3 className="text-[16px] tck-coarse:text-[18px] font-bold leading-[1.45] text-black/82 dark:text-white/92">报销抬头还没定，周五前要交</h3>
      <div className="mt-3 flex flex-col gap-2">
        {POINTS.map(([k, v]) => (
          <div key={k} className="flex items-baseline gap-2.5 rounded-xl bg-black/[0.022] px-3.5 py-2.5 dark:bg-white/[0.04]">
            <span className="shrink-0 font-semibold tabular-nums text-zinc-900 dark:text-zinc-50">{k}</span>
            <span className="text-black/60 dark:text-white/70">{v}</span>
          </div>
        ))}
      </div>
      <footer className="mt-3.5 flex flex-wrap gap-2.5">
        {actions.map((a) => (
          <Action key={a.id} id={a.id} action={a.action} payload={a.payload}
            className="inline-flex items-center justify-center rounded-full bg-zinc-900 px-5 py-2 text-[14px] font-medium text-white dark:bg-white dark:text-zinc-900">{a.label}</Action>
        ))}
      </footer>
    </div>
  );
}
