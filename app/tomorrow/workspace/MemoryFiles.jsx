import { useEffect, useRef, useState } from 'react';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api, useResource } from './api';
import { RequestState, Result } from './Shared';
import { useVerified } from './useVerified';

const path = 'memory/files';
function encode(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('这份文件读不出来，请换一份。'));
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(file);
  });
}

function FileFacts({ id }) {
  const record = useResource(path + '/' + encodeURIComponent(id));
  return <Result resource={record}>{({ facts }) => facts.length ? <ul>
    {facts.map((fact,index) => <li key={fact.factId || index}>{fact.text}</li>)}
  </ul> : <p className="subtle">这份文件里没找到要记的事（或还在读）。</p>}</Result>;
}

function describe(file) {
  if (file.status === 'reading') return '正在读…';
  if (file.status === 'failed') return '没读成，请删掉重传一次';
  return ['记下 ' + (file.remembered || 0) + ' 条', file.pendingAdded && file.pendingAdded + ' 条等你确认',
    file.truncated && '只读了开头'].filter(Boolean).join(' · ');
}

export default function MemoryFiles({ reload }) {
  const picker = useRef(null);
  const model = useVerified(path);
  const ask = useDialog();
  const [open, toggle] = useState(null);
  const reading = model.data?.items.some(file => file.status === 'reading');
  const last = useRef(false);
  const callbacks = useRef({});
  callbacks.current = { reload, refresh: model.retry };
  useEffect(() => {
    if (!model.data || model.error || model.busy) return;
    if (last.current) callbacks.current.reload();
    last.current = reading;
    if (!reading) return;
    const timer = setTimeout(() => callbacks.current.refresh(), 4000);
    return () => clearTimeout(timer);
  }, [reading, model.data, model.busy, model.error]);

  function upload(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    model.run(async signal => {
      if (!file.size || file.size > 5 * 1024 * 1024) throw Error('文件不能为空，单份上限 5 MiB。');
      return api(path, 'POST', {
        name: file.name.slice(0,80), mime: file.type || 'application/octet-stream', base64: await encode(file),
      }, signal);
    }, (fresh, receipt) => {
      if (!fresh.items.some(item => item.fileId === receipt.file?.fileId)) throw Error('尚未读到上传的文件。');
      reload();
      return '文件已上传。';
    });
  }

  async function remove(id) {
    if (!await ask('删掉这份文件？从它记下、你没改过的条目也会一起删。', { danger: true })) return;
    model.run(signal => api(path + '/' + encodeURIComponent(id), 'DELETE', undefined, signal), fresh => {
      if (fresh.items.some(file => file.fileId === id)) throw Error('未核实删除结果。');
      reload();
      return '已删除文件。';
    });
  }

  return <section className="pc-card pc-files">
    <div className="pc-line">
      <b>从文件里记</b>
      <input hidden type="file" aria-label="从文件里记" ref={picker} onChange={upload}
        accept=".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff"/>
      <button className="pc-btn" disabled={model.locked || !model.data} onClick={() => picker.current.click()}>选一个文件</button>
    </div>
    <RequestState {...model} fallback="正在读取文件列表…"/>
    {!model.data?.items.length && !model.error && !model.busy && <p>传一份 PDF、Word、图片或纯文本（简历、笔记、计划、截图…），我读完把和你有关的事记下来，拿不准的先给你确认。</p>}
    {model.data?.items.map(file => <div key={file.fileId}>
      <div className="pc-line">
        <button className="pc-fact" aria-expanded={open === file.fileId} onClick={() => toggle(open === file.fileId ? null : file.fileId)}>
          {file.name}<small>{describe(file)}</small>
        </button>
        <button className="pc-btn" aria-label={'删除文件 ' + file.name} onClick={() => remove(file.fileId)} disabled={model.locked}>删除</button>
      </div>
      {open === file.fileId && <FileFacts key={file.status} id={file.fileId}/>}
    </div>)}
  </section>;
}
