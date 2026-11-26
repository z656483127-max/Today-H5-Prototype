'use client';
export default function GeneralSettingsPage() {
  const rows = [
    { h: '通知', items: [{ t: '消息通知', d: 'Today 给你发送新消息时接收通知。', on: true }, { t: '入会提醒', d: '检测到会议时显示通知。', on: true }] },
    { h: '键盘快捷键', items: [
      { t: '快速聊天', d: '选择 Today 打开迷你聊天窗口的方式。', v: 'Ctrl+Alt+空格' },
      { t: '聊天记录搜索', d: '选择 Today 打开聊天记录搜索的方式。', v: 'Ctrl+K' },
      { t: '切换侧边栏', d: '选择 Today 打开和收起侧边栏的方式。', v: 'Ctrl+B' },
      { t: '打开设置', d: '选择 Today 打开设置的方式。', v: 'Ctrl+,' },
    ] },
    { h: '启动与运行', items: [{ t: '开机后自动启动 App', d: '', on: false }, { t: '运行时防止休眠', d: '屏幕关闭时也保持任务运行。', on: false }] },
    { h: '分享链接管理', items: [{ t: '暂无分享链接', d: '生成的分享链接会显示在这里，可随时撤销。' }] },
    { h: '关于 Today', items: [{ t: 'Today 1.28.0', d: '检查更新 · 用户协议 · 隐私政策' }] },
    { h: '联系支持', items: [{ t: '反馈与帮助', d: '遇到问题可在这里反馈，或发送日志协助排查。' }] },
  ];
  return (
    <div className="page">
      <div className="page-head"><h1>通用</h1></div>
      {rows.map((g) => (
        <div key={g.h} className="settings-section">
          <div className="muted-label">{g.h}</div>
          <div className="list-wrap">
            {g.items.map((it) => (
              <div className="row-item" key={it.t}>
                <div className="row-main">
                  <div className="row-title">{it.t}</div>
                  {it.d ? <div className="small">{it.d}</div> : null}
                </div>
                {it.v ? <span className="pill">{it.v} ▾</span> : null}
                {typeof it.on === 'boolean' ? <span className={`switch ${it.on ? 'on' : ''}`}><i /></span> : null}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
