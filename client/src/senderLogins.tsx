import { useEffect, useState } from 'react';
import { Modal, Input, Radio, Button, message } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import { getSenderLogins, saveSenderLogin, deleteSenderLogin, type SenderLogin } from './api';

// One shared copy of the list for every component that uses it
let cache: SenderLogin[] = [];
let loaded = false;
const subs = new Set<(l: SenderLogin[]) => void>();
const publish = (l: SenderLogin[]) => { cache = l; subs.forEach((f) => f(l)); };
export const reloadSenderLogins = () => getSenderLogins().then(publish).catch(() => {});

export function useSenderLogins(): SenderLogin[] {
  const [list, setList] = useState(cache);
  useEffect(() => {
    subs.add(setList);
    if (!loaded) { loaded = true; reloadSenderLogins(); }
    return () => { subs.delete(setList); };
  }, []);
  return list;
}

/** Address inside "Name <a@b.pt>" (or the string itself), lower case. */
export function senderAddress(from: string | null | undefined): string {
  const m = (from || '').match(/<([^>]+)>/);
  return (m ? m[1] : from || '').trim().toLowerCase();
}

/** Login site for a sender: the exact address wins over its domain. */
export function findSenderLogin(from: string | null | undefined, list: SenderLogin[]): SenderLogin | null {
  const addr = senderAddress(from);
  if (!addr.includes('@')) return null;
  const domain = addr.slice(addr.indexOf('@'));
  return list.find((l) => l.pattern === addr) || list.find((l) => l.pattern === domain) || null;
}

export function openLogin(l: SenderLogin) {
  window.open(l.url, '_blank', 'noopener,noreferrer');
}

/** Associate (or change / remove) the login site of the sender of an email. */
export function SenderLoginModal({ from, onClose }: { from: string | null; onClose: () => void }) {
  const list = useSenderLogins();
  const addr = senderAddress(from);
  const domain = addr.includes('@') ? addr.slice(addr.indexOf('@')) : '';
  const existing = from ? findSenderLogin(from, list) : null;
  const [pattern, setPattern] = useState<string | undefined>(undefined);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!from) return;
    // Editing: show what is saved. New: nothing is chosen for the user.
    setPattern(existing?.pattern);
    setUrl(existing?.url || '');
  }, [from]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!pattern) return;
    setBusy(true);
    try {
      await saveSenderLogin(pattern, url.trim());
      // Scope changed (address <-> domain): the old association would still match
      if (existing && existing.pattern !== pattern) await deleteSenderLogin(existing.id);
      await reloadSenderLogins();
      message.success('Site de login guardado');
      onClose();
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao guardar');
    } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!existing) return;
    setBusy(true);
    try { await deleteSenderLogin(existing.id); await reloadSenderLogins(); onClose(); }
    catch { message.error('Erro ao remover'); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title="Site de login do remetente"
      open={!!from}
      onCancel={() => !busy && onClose()}
      destroyOnClose
      footer={[
        existing && <Button key="del" danger disabled={busy} onClick={remove} style={{ float: 'left' }}>Remover</Button>,
        <Button key="c" disabled={busy} onClick={onClose}>Cancelar</Button>,
        <Button key="ok" type="primary" loading={busy} disabled={!pattern || !/^https?:\/\/\S+\.\S+/i.test(url.trim())} onClick={save}>OK</Button>,
      ]}
    >
      <div style={{ fontSize: 12, color: '#595959', marginBottom: 6 }}>Aplicar a</div>
      <Radio.Group value={pattern} onChange={(e) => setPattern(e.target.value)} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <Radio value={addr}>Só este endereço: <b>{addr}</b></Radio>
        {domain && <Radio value={domain}>Todos os emails de <b>{domain}</b></Radio>}
      </Radio.Group>
      <div style={{ fontSize: 12, color: '#595959', margin: '12px 0 6px' }}>Endereço do site de login</div>
      <Input type="url" name="fx-login-url" autoComplete="off" placeholder="https://..." value={url}
        onChange={(e) => setUrl(e.target.value)} onPressEnter={save} />
      <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 8 }}>
        O site abre num separador novo; a password e os códigos são introduzidos lá. A app não os guarda.
      </div>
    </Modal>
  );
}

/** List of the associations, for the settings panel. */
export function SenderLoginsSection() {
  const list = useSenderLogins();
  if (list.length === 0) {
    return <div style={{ fontSize: 12, color: '#8c8c8c' }}>Ainda não há nenhum. Botão direito num email → "Associar site de login...".</div>;
  }
  return (
    <div>
      {list.map((l) => (
        <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, padding: '3px 0' }}>
          <span style={{ width: 200, flexShrink: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={l.pattern}>{l.pattern}</span>
          <a href={l.url} target="_blank" rel="noopener noreferrer" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.url}</a>
          <Button type="text" size="small" danger icon={<DeleteOutlined />}
            onClick={() => Modal.confirm({
              title: `Remover o site de login de ${l.pattern}?`, okText: 'Remover', okButtonProps: { danger: true }, cancelText: 'Cancelar',
              onOk: async () => { await deleteSenderLogin(l.id); await reloadSenderLogins(); },
            })} />
        </div>
      ))}
    </div>
  );
}
