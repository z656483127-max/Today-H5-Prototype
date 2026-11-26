'use client';
import { SKILLS_LIVE } from '@/lib/fake';

export default function SkillsPage() {
  return (
    <div className="page">
      <div className="page-head"><h1>技能</h1><button className="pill primary" style={{ marginLeft: 'auto' }}>+ 添加技能</button></div>
      <div className="list-wrap">
        {SKILLS_LIVE.map((s) => (
          <div className="row-item" key={s.id}>
            <span className="dev-icon">📖</span>
            <div className="row-main">
              <div className="row-title">{s.name}</div>
              <div className="small">{s.desc}</div>
              {s.unauthorized ? <div className="err">未授权</div> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
