import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { api } from './api';

function encode(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('读取文件失败'));
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(file);
  });
}

export function useChatFiles(fail) {
  const ask = useDialog();
  const [files, update] = useState([]);
  const [pending, lock] = useState(false);
  async function upload(file) {
    if (!file || pending || files.length >= 3) return;
    if (!file.size || file.size > 5 * 1024 * 1024) return fail('文件不能为空，单份上限 5 MiB');
    lock(true);
    fail('');
    try {
      const name = file.name.slice(0, 80);
      const data = await api('conversations/files', 'POST', {
        name, mime: file.type || 'application/octet-stream', base64: await encode(file),
      });
      if (!data.file?.fileId) throw Error('上传未确认，请重试');
      update(prev => [...prev, { ...data.file, name }]);
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }
  async function remove(id) {
    if (pending) return;
    lock(true);
    fail('');
    try {
      await api('conversations/files/' + encodeURIComponent(id), 'DELETE');
      update(prev => prev.filter(f => f.fileId !== id));
    } catch (e) {
      if (e.status === 409 && await ask('附件已被消息使用，无法撤回。仅从当前草稿移除？', { danger: true })) {
        update(prev => prev.filter(f => f.fileId !== id));
      } else fail(e.message);
    } finally { lock(false); }
  }
  return { files, upload, remove, pending, clear: () => update([]) };
}
