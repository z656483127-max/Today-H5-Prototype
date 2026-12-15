import { Button, Card } from '@/components/tomorrow/design';

export function RequestState({ busy, error, retry, notice, fallback = '正在加载…' }) {
  if (busy) return <p role="status" aria-busy="true">{fallback}</p>;
  if (error) return <>
    <p role="alert">{error}</p>
    {retry && <Button onClick={retry}>重试</Button>}
  </>;
  return notice ? <p role="status">{notice}</p> : null;
}

export function Result({ resource: { data, error, reload }, children, fallback }) {
  if (error) return <Card><RequestState error={error} retry={reload}/></Card>;
  if (data == null) return <RequestState busy fallback={fallback}/>;
  return children(data);
}

export function Empty({ children }) {
  return <Card><p role="status" className="subtle">{children}</p></Card>;
}
