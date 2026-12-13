"use client";

// 2026-12-13 用户拍板：只保留经典版。工作台入口软下线——直接访问也跳回经典版。
// （物理删除工作台代码 + e2e/守卫清场，安排在演示后，避免会前动构建。）
import { useEffect } from 'react';

export default function WorkspaceRetired() {
  useEffect(() => { window.location.replace('/tomorrow.html'); }, []);
  return <main style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
    <p role="status">工作台已下线，正在返回经典版…</p>
    <p><a href="/tomorrow.html">如果没有自动跳转，点这里</a></p>
  </main>;
}
