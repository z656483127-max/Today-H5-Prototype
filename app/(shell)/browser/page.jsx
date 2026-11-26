'use client';
import { BROWSER_STATE } from '@/lib/fake';

export default function BrowserPage() {
  return (
    <div className="page">
      <div className="page-head"><h1>浏览器</h1></div>
      {!BROWSER_STATE.connected ? (
        <div className="empty-box tall"><div className="empty-title">无法连接浏览器</div><div className="empty-desc">安装浏览器扩展或连接云电脑后可用</div></div>
      ) : null}
    </div>
  );
}
