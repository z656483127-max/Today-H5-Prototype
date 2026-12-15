import { Button, Card, Fieldset, Input, Modal, Select, Toast } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import Incremental from './Incremental';
import { useState } from 'react';
import { api, useResource } from './api';
import { Empty, Result } from './Shared';

const base = 'documents/entity';

export default function Documents() {
  const list = useResource(base);
  const [active, select] = useState(null);
  const [message, notify] = useState('');
  function saved(text) {
    select(null);
    list.reload();
    notify(text);
  }
  return <>
    <Button onClick={() => select({})}>新建文档</Button>
    <Result resource={list}>{({ items }) => items.length ? <Incremental items={items}>{doc =>
      <Card key={doc.docId} aria-label={doc.title}>
        <p className="subtle">{doc.format.toUpperCase()} · v{doc.currentVersion}</p>
        <h2>{doc.title}</h2>
        <Button tone="quiet" onClick={() => select(doc)}>管理版本</Button>
      </Card>}</Incremental> : <Empty>还没有文档。可以从一段 Markdown 正文开始。</Empty>}</Result>
    {active && <Editor doc={active} saved={saved} close={() => select(null)} />}
    <Toast message={message} onDismiss={notify}/>
  </>;
}

function Editor({ doc, saved, close }) {
  const [mode, change] = useState(doc.docId ? 'history' : 'create');
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const path = base + '/' + encodeURIComponent(doc.docId);
  async function write(target, method, body) {
    if (busy) return;
    setBusy(true);
    fail('');
    try {
      const result = await api(target, method, body);
      saved(method === 'DELETE' ? '已删除文档' : '已保存 v' + result.doc.currentVersion);
    } catch (e) {
      fail(e.message);
      setBusy(false);
    }
  }
  function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (mode === 'create') return write(base, 'POST', body);
    if (mode === 'rename') return write(path, 'PATCH', body);
    if (mode === 'delete') return write(path, 'DELETE');
    return write(path + '/versions', 'POST', body);
  }
  return <Modal title={doc.title || '新建文档'} onClose={() => !busy && close()}>
    <Fieldset disabled={busy}>
      {mode === 'history' ? <>
        <div className="tm-actions">
          <Button onClick={() => change('append')}>新版本</Button>
          <Button tone="quiet" onClick={() => change('rename')}>改名</Button>
          <Button tone="danger" onClick={() => change('delete')}>删除</Button>
        </div>
        <History path={path} write={write}/>
      </> : <form className="tm-stack" onSubmit={submit}>
        {['rename','create'].includes(mode) && <Input required maxLength={120} label="标题" name="title" defaultValue={doc.title}/>}
        {mode === 'create' && <Select label="文档格式" name="format">
          {['docx','pptx','xlsx','pdf'].map(f => <option key={f}>{f}</option>)}
        </Select>}
        {['append','create'].includes(mode) &&
          <textarea required name="markdown" rows={8} aria-label="完整正文" placeholder="输入完整 Markdown 正文，历史版本会保留"/>}
        {mode === 'delete' && <p>删除后不能恢复，确定删除此文档及所有版本吗？</p>}
        <Button type="submit" tone={mode === 'delete' ? 'danger' : 'primary'}>
          {mode === 'delete' ? '确认删除' : '保存'}
        </Button>
      </form>}
    </Fieldset>
    {busy && <p role="status">处理中…</p>}
    {error && <p role="alert">{error}</p>}
  </Modal>;
}

function History({ path, write }) {
  const ask = useDialog();
  return <Result resource={useResource(path)}>{({ doc, versions }) =>
    versions.map(v => <div key={v.version} className="tm-actions">
      <a download={v.filename} href={'/api/generate/v1/artifacts/' + encodeURIComponent(v.artifactHash) + '?dl=1'}>
        下载 v{v.version}
      </a>
      {v.version !== doc.currentVersion && <Button tone="quiet" onClick={async () => {
        if (await ask('将 v' + v.version + ' 的内容另存为最新版本？')) {
          write(path + '/versions/' + v.version + '/restore', 'POST', {});
        }
      }}>恢复为新版本</Button>}
    </div>)}</Result>;
}
