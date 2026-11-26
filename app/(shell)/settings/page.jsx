import { Field, SectionTitle } from '@/components/ui';

export default function SettingsPage() {
  return (
    <div className="page">
      <div className="page-head"><h1>设置</h1><span className="footnote">账号与安全</span></div>
      <div className="form">
        <Field label="手机号"><input type="text" defaultValue="138****8000" disabled /></Field>
        <Field label="昵称"><input type="text" defaultValue="你" /></Field>
        <Field label="通知" hint="早报 09:00 / 晚报 21:00，可单独关闭"><input type="text" defaultValue="早报 09:00，晚报 21:00" /></Field>
        <Field label="快捷键" hint="快速唤起、搜索、切换侧栏"><input type="text" defaultValue="Ctrl+Alt+空格 / Ctrl+K" /></Field>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="pill primary">保存</button>
          <button className="pill">退出登录</button>
        </div>
      </div>
    </div>
  );
}
