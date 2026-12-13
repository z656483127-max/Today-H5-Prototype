import { useState } from 'react';
import { Button } from '@/components/tomorrow/design';

const batch = 20;

export default function Incremental({ items, children }) {
  const [limit, setLimit] = useState(batch);
  return <>
    {items.slice(0, limit).map(children)}
    {limit < items.length && <Button tone="quiet" onClick={() => setLimit(n => n + batch)}>
      加载更多（已显示 {limit} / {items.length}）
    </Button>}
  </>;
}
