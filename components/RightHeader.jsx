'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export default function RightHeader() {
  const path = usePathname();
  const tabs = [['/today','Today'],['/tasks','任务'],['/memory','记忆'],['/profile','我的']];
  const active = tabs.find(([h]) => path.startsWith(h))?.[0] || '/today';
  return (
    <div className="tabs">
      {tabs.map(([href,label]) => (
        <Link key={href} href={href} className={`tab ${active===href?'active':''}`}>{label}</Link>
      ))}
      <div className="tab-tools">
        <a className="ghost" href="/demo">演示导览</a>
        <StateSwitch />
      </div>
    </div>
  );
}

function StateSwitch() {
  const links = [['normal','正常'],['empty','空'],['loading','加载中']];
  const cur = typeof window === 'undefined' ? 'normal' : (new URLSearchParams(window.location.search).get('state') || 'normal');
  return (
    <span className="state-switch">
      <span className="state-label">状态：</span>
      {links.map(([s,label]) => (
        <a key={s} className={cur===s?'on':''} href={`?state=${s}`}>{label}</a>
      ))}
    </span>
  );
}
