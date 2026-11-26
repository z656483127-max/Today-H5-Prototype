import { SHARE_SAMPLE } from '@/lib/demo/share-sample';
import { BlockRenderer } from '@/components/ui';

export default async function SharePage({ params }) {
  const { token } = await params;
  const card = SHARE_SAMPLE.card;
  return (
    <div className="share-page">
      <div className="share-card card">
        <div className="tag">分享自 Today · {SHARE_SAMPLE.sharedBy}</div>
        <h1>{card.title}</h1>
        {card.subtitle ? <div className="sub">{card.subtitle}</div> : null}
        <BlockRenderer blocks={card.body} />
        <div className="share-foot">
          <span className="footnote">token: {token} · 公开只读</span>
          <button className="pill primary">打开 Today</button>
        </div>
      </div>
    </div>
  );
}
