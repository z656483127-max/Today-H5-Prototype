import { useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { api } from './api';
import { RequestState } from './Shared';

export default function ExportData() {
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [name, show] = useState('');
  async function download() {
    if (busy) return;
    lock(true);
    fail('');
    show('');
    try {
      const { blob, name } = await api('export');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = name;
      try {
        link.click();
        show(name);
      } finally { setTimeout(() => URL.revokeObjectURL(link.href), 60000); }
    } catch (e) {
      fail(e.status === 403 ? '当前账号没有导出权限。' : e.message);
    } finally { lock(false); }
  }
  return <Card>
    <h2>个人数据</h2>
    <p className="subtle">JSON 文件含聊天与记忆等私人信息，请妥善保管。</p>
    <Button disabled={busy} onClick={download}>{error ? '重试导出' : '导出我的数据'}</Button>
    <RequestState busy={busy} fallback="正在准备导出…" error={error} notice={name && '已请求下载 ' + name}/>
  </Card>;
}
