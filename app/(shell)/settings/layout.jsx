import Link from 'next/link';
import { SETTINGS_NAV } from '@/lib/ui/settings-nav';

export default function SettingsLayout({ children }) {
  return (
    <div className="settings-wrap">
      <aside className="settings-nav">
        {SETTINGS_NAV.map(g => (
          <div key={g.group} className="nav-group">
            <div className="nav-title">{g.group}</div>
            {g.items.map(it => (
              <Link key={it.label} href={it.href} className="nav-item">
                <span>{it.label}</span>
                <span className="small">{it.desc}</span>
              </Link>
            ))}
          </div>
        ))}
        <div className="invite-card">
          <div>
            <div className="row-title">邀请好友</div>
            <div className="small">邀请好友，获取额外额度</div>
          </div>
          <button className="pill primary">去邀请</button>
        </div>
      </aside>
      <div className="settings-body">{children}</div>
    </div>
  );
}
