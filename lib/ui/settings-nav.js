// UI-ONLY 结构常量（非数据源）：设置面板左导航分组
// 依据：实机设置面板 5 组 12 项结构（M3-3 已按实机核对）
export const SETTINGS_NAV = [
  { group: '账号与安全', items: [{ label: '账号', href: '/settings', desc: '手机号、昵称、退出登录' }] },
  { group: '订阅', items: [
    { label: '模型', href: '/settings/model', desc: '选择使用的大模型与倍率' },
    { label: '用量', href: '/settings/subscription', desc: '剩余额度与用量明细' },
  ] },
  { group: '连接器', items: [
    { label: '连接应用', href: '/settings/connectors', desc: '飞书、钉钉、邮箱等' },
    { label: '连接设备', href: '/settings/devices', desc: '本机、云电脑、手机' },
    { label: '技能', href: '/settings/skills', desc: '已启用技能与授权' },
    { label: '连接聊天工具', href: '/settings/channels', desc: '微信、钉钉、Telegram' },
  ] },
  { group: '通用', items: [
    { label: '通知', href: '/settings/general', desc: '消息通知、入会提醒' },
    { label: '快捷键', href: '/settings/general', desc: '快速聊天、搜索、侧栏、设置' },
    { label: '启动与运行', href: '/settings/general', desc: '开机自启、防休眠' },
    { label: '分享链接管理', href: '/settings/general', desc: '已生成分享链接' },
  ] },
  { group: '其他', items: [
    { label: '关于 Today', href: '/settings/general', desc: '版本与协议' },
    { label: '联系支持', href: '/settings/general', desc: '反馈与帮助' },
  ] },
];
