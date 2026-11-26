'use client';
export default function GlobalError({ error, reset }) {
  return (
    <div style={{ padding: 24 }}>
      <h2>页面出错了</h2>
      <p style={{ color: '#666' }}>{error?.message || '未知错误'}</p>
      <button className="pill primary" onClick={() => reset()}>重试</button>
    </div>
  );
}
