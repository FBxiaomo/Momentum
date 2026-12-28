import { useEffect, useRef, useState } from 'react';
import { Header } from '../components/Header';
import { MaiIcon } from '../components/MainNavigation';

type DocumentGrant = { projectId: string; projectName: string; paths: string[]; expiresAt: number };
type SharedDocument = { path: string; text: string; truncated: boolean };
type MlinDocumentsApi = {
  list(): Promise<DocumentGrant[]>;
  read(projectId: string, paths: string[]): Promise<SharedDocument[]>;
};

export function MlinScreen({ api, deviceId }: { api?: MlinDocumentsApi; deviceId?: string }) {
  return (
    <div className="screen">
      <Header title="Mlin" />
      <div className="screen-body mlin-screen-body">
        <div className="mlin-screen-intro">
          <MaiIcon size={48} />
          <h1>小迈</h1>
          <p>在这里查看电脑端授权给你的文档。</p>
        </div>
        {api ? <MlinDocuments key={deviceId} api={api} /> : (
          <p className="empty-hint">连接电脑后可查看授权文档。</p>
        )}
      </div>
    </div>
  );
}

function MlinDocuments({ api }: { api: MlinDocumentsApi }) {
  const [grants, setGrants] = useState<DocumentGrant[]>();
  const [files, setFiles] = useState<SharedDocument[]>([]);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [expires, setExpires] = useState<number>();
  const requestId = useRef(0);
  useEffect(() => {
    const clear = () => {
      requestId.current++;
      setFiles([]);
      setGrants(undefined);
      setPending(false);
    };
    const onVisibility = () => { if (document.hidden) clear(); };
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', onVisibility);
    const expire = expires === undefined ? undefined : window.setTimeout(clear, Math.max(0, expires - Date.now()));
    return () => {
      window.removeEventListener('pagehide', clear);
      document.removeEventListener('visibilitychange', onVisibility);
      if (expire !== undefined) clearTimeout(expire);
    };
  }, [expires]);
  async function action(grant?: DocumentGrant, file?: string) {
    const id = ++requestId.current;
    setExpires(undefined);
    setPending(true);
    setFailed(false);
    setFiles([]);
    try {
      if (grant && file) {
        const result = await api.read(grant.projectId, [file]);
        if (id !== requestId.current || document.hidden) return;
        setExpires(grant.expiresAt);
        if (grant.expiresAt > Date.now()) setFiles(result);
      } else {
        const result = await api.list();
        if (id === requestId.current && !document.hidden) setGrants(result);
      }
    } catch { if (id === requestId.current) setFailed(true); }
    finally { if (id === requestId.current) setPending(false); }
  }
  return <section className="settings-card" style={{ padding: 12 }}>
    <button type="button" className="settings-action-btn" disabled={pending} onClick={() => void action()}>Mlin 授权文档</button>
    {failed && <p role="alert">无法读取授权文档。请在电脑端检查授权。</p>}
    {grants?.length === 0 && <p>当前没有授权文档</p>}
    {grants?.map(grant => <div key={grant.projectId}>
      <strong>{grant.projectName}</strong>
      {grant.paths.map(file => <button style={{ overflowWrap: 'anywhere' }} key={file} type="button" className="settings-action-btn"
        disabled={pending || grant.expiresAt <= Date.now()} onClick={() => void action(grant, file)}>{file}</button>)}
    </div>)}
    {files.map(file => <div key={file.path}>
      {file.truncated && <p>仅显示文档开头</p>}
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '30vh', overflow: 'auto' }}>{file.text}</pre>
    </div>)}
  </section>;
}
