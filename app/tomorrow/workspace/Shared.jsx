import { Button, Card } from '@/components/tomorrow/design';

export function Result({ resource: { data, error, reload }, children }) {
  if (error) return <Card><p role="alert">{error}</p><Button onClick={reload}>重试</Button></Card>;
  if (!data) return <p role="status" aria-busy="true">正在加载…</p>;
  return children(data);
}

export function Empty({ children }) {
  return <Card><p className="subtle">{children}</p></Card>;
}
