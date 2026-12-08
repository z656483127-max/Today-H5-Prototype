#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
today-spec 查询工具：把 Today 原版逆向材料做成可程序化查询的白盒标准模块。

用法（命令行）：
  python today_spec.py lookup "<关键词>"     # 在 20 份规格 Markdown 里搜关键词（返回命中段）
  python today_spec.py enum                  # 列出 242 枚举（值+长度）
  python today_spec.py enum "<关键词>"       # 过滤枚举
  python today_spec.py api                   # 列出 141 API
  python today_spec.py api "<路径片段>"      # 过滤 API
  python today_spec.py class "<类名片段>"    # 查 className 分布
  python today_spec.py component "<片段>"    # 查组件
  python today_spec.py i18n "<key片段>"      # 查 i18n key
  python today_spec.py boundary              # 输出实测边界值速查表
  python today_spec.py nine-state            # 输出判断 9 态速查
  python today_spec.py index                 # 输出材料索引

作为 MCP 接入：本文件同时可被 MCP 宿主（stdio JSON-RPC）调用；
DSH 用户也可以直接把它当 skill 的参考脚本（命令行即查）。
"""
import os, sys, re, csv, json

BASE = os.path.dirname(os.path.abspath(__file__))
SPEC = os.path.join(BASE, 'docs')
DATA = os.path.join(BASE, 'data')

def load_tsv(name, delim='\t'):
    p = os.path.join(DATA, name)
    if not os.path.exists(p):
        return []
    with open(p, encoding='utf-8', errors='replace') as fh:
        return list(csv.reader(fh, delimiter=delim))

def grep_specs(keyword, ctx=2):
    """在全部规格 Markdown 里搜关键词，返回命中文件名+上下文行。"""
    hits = []
    kw = keyword.lower()
    for f in sorted(os.listdir(SPEC)):
        if not f.endswith('.md'):
            continue
        lines = open(os.path.join(SPEC, f), encoding='utf-8', errors='replace').read().split('\n')
        for i, line in enumerate(lines):
            if kw in line.lower():
                lo = max(0, i - ctx); hi = min(len(lines), i + ctx + 1)
                hits.append((f, i + 1, '\n'.join(lines[lo:hi])))
                if len(hits) >= 12:
                    return hits
    return hits

def cmd_lookup(args):
    kw = ' '.join(args) if args else ''
    if not kw:
        print('用法: today_spec.py lookup "<关键词>"'); return 1
    hits = grep_specs(kw)
    if not hits:
        print(f'未命中: {kw}'); return 1
    for f, ln, ctx in hits:
        print(f'--- {f}:{ln} ---')
        print(ctx)
    return 0

def cmd_enum(args):
    rows = load_tsv('all_enums.tsv')
    kw = ' '.join(args).lower() if args else ''
    n = 0
    for r in rows[1:]:
        if len(r) < 3: continue
        values = r[2]
        if kw and kw not in values.lower(): continue
        print(f"{r[0]} 值 x{r[1]}: {values[:120]}")
        n += 1
        if n >= 50: break
    print(f'(共 {len(rows)-1} 枚举，显示 {n})')
    return 0

def cmd_api(args):
    rows = load_tsv('api_full.tsv')
    kw = ' '.join(args).lower() if args else ''
    n = 0
    for r in rows[1:]:
        if len(r) < 2: continue
        method, path = r[0], r[1]
        if kw and kw not in (path.lower() + method.lower()): continue
        print(f"{method:6} {path}")
        n += 1
        if n >= 80: break
    print(f'(共 {len(rows)-1} API，显示 {n})')
    return 0

def cmd_class(args):
    rows = load_tsv('all_classes.tsv')
    kw = ' '.join(args).lower() if args else ''
    total = 0
    for r in rows[1:]:
        if len(r) < 2: continue
        if kw and kw not in r[0].lower(): continue
        total += int(r[1]) if r[1].isdigit() else 0
        if kw:
            print(f"{r[0]}: 出现 {r[1]} 次")
    if not kw:
        print(f'共 {len(rows)-1} 个 className')
    else:
        print(f'命中类名出现合计 {total} 次')
    return 0

def cmd_component(args):
    rows = load_tsv('all_components.tsv')
    kw = ' '.join(args).lower() if args else ''
    for r in rows[1:]:
        if len(r) < 2: continue
        if kw and kw not in r[1].lower(): continue
        print(f"{r[1]} (chunk {r[0]}, props {r[2] if len(r)>2 else '?'})")
    print(f'(共 {len(rows)-1} 组件)')
    return 0

def cmd_i18n(args):
    rows = load_tsv('all_i18n_keys.tsv')
    kw = ' '.join(args).lower() if args else ''
    for r in rows[1:]:
        if len(r) < 2: continue
        if kw and kw not in r[0].lower(): continue
        print(f"{r[0]} x{r[1]}")
    print(f'(共 {len(rows)-1} keys)')
    return 0

def cmd_boundary():
    print("""Today 实测边界值速查（来源：13_实测边界值_第七轮取证.md）：
  上下文 950KB≈237k token 收下 / 1000KB≈250k 报 400（官方 200k；单条 1MiB）
  截断：头部 60% + 尾部 40%
  附件 20MB；回复 30 分钟（第三方常量待核）；空闲断流 90s；WS 8s
  轮询 700ms/50 条；progress=已用 vs progressText=剩余
  倍率 1/4/5/8/16×；不注册握手→4003；错 optionId→403；设备 ID web_<uuid>
  心跳 30s（APK 实测）""")
    return 0

def cmd_nine_state():
    print("""判断管道 9 态 actOutcome（来源：08_L5_接口层 §03.4）：
  push · noDelivery · deferredDnd · suppressed · pending ·
  quarantined · canceled · notRun · unknown
三中间态语义：时间不对=deferredDnd / 不应发=suppressed / 不能发=quarantined
管道：7 源(connector/news/open/life_options/deep_work/explorer/legacy_outreach)
  → sourceRuns → candidates(fact≤32768+evidences≤100+freshUntil)
  → router(fast/queue/refuse+reasonCode+confidence 0-1)
  → importance(important/notImportant→selected/pendingImportant)
  → act → relay(plannedRelay) → 9 态
notifyPolicy: always | if_action；判断的是「信息」不是「人」""")
    return 0

def cmd_index():
    print("""today-spec 模块结构：
  docs/   20 份规格 Markdown（L0-L7 + 契约 + 复盘）
  data/   22 个核心数据（classes 2812/components 1054/enums 242/api 141/i18n 1775/...）
  本文件  查询工具
命令：lookup/enum/api/class/component/i18n/boundary/nine-state/index
相关报告：docs/research/today-original-20261205/（10 份逐字分析 + 六链路对照）""")
    return 0

COMMANDS = {
    'lookup': cmd_lookup, 'enum': cmd_enum, 'api': cmd_api,
    'class': cmd_class, 'component': cmd_component, 'i18n': cmd_i18n,
    'boundary': cmd_boundary, 'nine-state': cmd_nine_state, 'index': cmd_index,
}
NO_ARG = {'boundary', 'nine-state', 'index'}

def main():
    args = sys.argv[1:]
    if not args or args[0] in ('-h', '--help', 'help'):
        print(__doc__)
        return 0
    cmd = args[0]
    fn = COMMANDS.get(cmd)
    if not fn:
        print(f'未知命令 {cmd}。可用: ' + ', '.join(COMMANDS.keys()))
        return 1
    return fn() if cmd in NO_ARG else fn(args[1:])

if __name__ == '__main__':
    sys.exit(main())
