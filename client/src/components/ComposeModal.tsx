import { useEffect, useRef, useState } from 'react';
import { Modal, Input, Spin, Tooltip, message } from 'antd';
import {
  BoldOutlined, ItalicOutlined, UnderlineOutlined, StrikethroughOutlined,
  UnorderedListOutlined, OrderedListOutlined, FontColorsOutlined, HighlightOutlined, ClearOutlined, PaperClipOutlined,
} from '@ant-design/icons';
import { getComposeDefaults, sendComposed, getEmailBody, getEmailAttachments, getUsedAddresses, forgetUsedAddress, type MailAttachment } from '../api';
import AddressInput from './AddressInput';
import type { Email } from '../types';

export type ComposeMode = 'reply' | 'replyAll' | 'forward';

const TITLES: Record<ComposeMode, string> = {
  reply: 'Responder',
  replyAll: 'Responder a todos',
  forward: 'Reencaminhar',
};

const TEXT_COLORS = ['#000000', '#f5222d', '#fa8c16', '#52c41a', '#1677ff', '#722ed1'];
const MARK_COLORS = ['#fff566', '#b7eb8f', '#91caff', '#ffadd2', 'transparent'];

// Toolbar button: onMouseDown + preventDefault keeps the selection inside the editor
function Tb({ title, onRun, children }: { title: string; onRun: () => void; children: React.ReactNode }) {
  return (
    <Tooltip title={title} mouseEnterDelay={0.5}>
      <span
        onMouseDown={(e) => { e.preventDefault(); onRun(); }}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 26, borderRadius: 4, cursor: 'pointer', fontSize: 14 }}
        onMouseEnter={(e) => (e.currentTarget.style.background = '#f0f0f0')}
        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
      >
        {children}
      </span>
    </Tooltip>
  );
}

interface Props {
  email: Email | null;
  mode: ComposeMode | null;
  onClose: () => void;
  onSent: () => void;
}

/** Write and send a reply / forward from the app. The original message is quoted by the server. */
function ComposeModal({ email, mode, onClose, onSent }: Props) {
  const open = !!email && !!mode;
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [known, setKnown] = useState<string[]>([]); // addresses used before
  const forget = (a: string) => {
    forgetUsedAddress(a)
      .then(() => setKnown((l) => l.filter((x) => x !== a)))
      .catch(() => message.error('Erro ao esquecer o endereço'));
  };
  const [subject, setSubject] = useState('');
  const editorRef = useRef<HTMLDivElement>(null);
  const [original, setOriginal] = useState<string | null>(null); // srcDoc of the quoted message
  const [atts, setAtts] = useState<MailAttachment[]>([]);
  const [palette, setPalette] = useState<'fore' | 'mark' | null>(null);
  const cmd = (name: string, value?: string) => { editorRef.current?.focus(); document.execCommand(name, false, value); };

  useEffect(() => {
    if (!email || !mode) return;
    getUsedAddresses().then(setKnown).catch(() => { /* no suggestions */ });
    setTo([]); setCc([]); setSubject(''); setFrom(''); setPalette(null);
    if (editorRef.current) editorRef.current.innerHTML = '';
    setOriginal(null); setAtts([]);
    const id = email.id;
    let stale = false;
    // What the server will quote / attach, shown so the user sees what goes out
    getEmailBody(id).then((b) => {
      if (stale) return;
      const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      setOriginal(b.contentType === 'html' ? b.content
        : `<pre style="white-space:pre-wrap;font-family:Segoe UI,Arial,sans-serif;font-size:13px;margin:0">${esc(b.content)}</pre>`);
    }).catch(() => { if (!stale) setOriginal(''); });
    if (mode === 'forward' && email.hasAttachments) {
      getEmailAttachments(id).then((a) => { if (!stale) setAtts(a); }).catch(() => {});
    }
    setLoading(true);
    getComposeDefaults(email.id, mode)
      .then((d) => { setTo(d.to); setCc(d.cc); setSubject(d.subject); setFrom(d.from); })
      .catch((e) => message.error(e?.response?.data?.error || 'Erro ao preparar a resposta'))
      .finally(() => setLoading(false));
    return () => { stale = true; };
  }, [email?.id, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    if (!email || !mode) return;
    setSending(true);
    try {
      const html = editorRef.current?.innerHTML || '';
      await sendComposed(email.id, { mode, to, cc, subject, html });
      message.success('Email enviado');
      onSent();
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao enviar', 10);
    } finally {
      setSending(false);
    }
  };

  const label: React.CSSProperties = { width: 62, fontSize: 12, color: '#595959', flexShrink: 0 };
  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 };

  return (
    <Modal
      title={mode ? TITLES[mode] : ''}
      open={open}
      onCancel={() => !sending && onClose()}
      onOk={send}
      okText="Enviar"
      cancelText="Cancelar"
      okButtonProps={{ disabled: loading || to.length === 0, loading: sending }}
      cancelButtonProps={{ disabled: sending }}
      maskClosable={false}
      destroyOnClose
      width={720}
    >
      <Spin spinning={loading}>
        <div style={row}><span style={label}>De</span><span style={{ fontSize: 13 }}>{from}</span></div>
        <div style={row}>
          <span style={label}>Para</span>
          <AddressInput value={to} onChange={setTo} known={known} exclude={[...to, ...cc]} onForget={forget}
            placeholder="Endereços (Enter, vírgula ou espaço para separar)" />
        </div>
        <div style={row}>
          <span style={label}>Cc</span>
          <AddressInput value={cc} onChange={setCc} known={known} exclude={[...to, ...cc]} onForget={forget} />
        </div>
        <div style={row}>
          <span style={label}>Assunto</span>
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </div>
        <div style={{ border: '1px solid #d9d9d9', borderRadius: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '3px 6px', borderBottom: '1px solid #f0f0f0', position: 'relative' }}>
            <Tb title="Negrito (Ctrl+B)" onRun={() => cmd('bold')}><BoldOutlined /></Tb>
            <Tb title="Itálico (Ctrl+I)" onRun={() => cmd('italic')}><ItalicOutlined /></Tb>
            <Tb title="Sublinhado (Ctrl+U)" onRun={() => cmd('underline')}><UnderlineOutlined /></Tb>
            <Tb title="Rasurado" onRun={() => cmd('strikeThrough')}><StrikethroughOutlined /></Tb>
            <span style={{ width: 1, height: 18, background: '#e8e8e8', margin: '0 4px' }} />
            <Tb title="Lista com marcas" onRun={() => cmd('insertUnorderedList')}><UnorderedListOutlined /></Tb>
            <Tb title="Lista numerada" onRun={() => cmd('insertOrderedList')}><OrderedListOutlined /></Tb>
            <span style={{ width: 1, height: 18, background: '#e8e8e8', margin: '0 4px' }} />
            <Tb title="Cor do texto" onRun={() => setPalette(palette === 'fore' ? null : 'fore')}><FontColorsOutlined /></Tb>
            <Tb title="Realce" onRun={() => setPalette(palette === 'mark' ? null : 'mark')}><HighlightOutlined /></Tb>
            <Tb title="Limpar formatação" onRun={() => cmd('removeFormat')}><ClearOutlined /></Tb>
            {palette && (
              <span style={{ display: 'inline-flex', gap: 6, marginLeft: 8, alignItems: 'center' }}>
                {(palette === 'fore' ? TEXT_COLORS : MARK_COLORS).map((c) => (
                  <span
                    key={c}
                    title={c === 'transparent' ? 'Sem realce' : undefined}
                    onMouseDown={(e) => { e.preventDefault(); cmd(palette === 'fore' ? 'foreColor' : 'hiliteColor', c); setPalette(null); }}
                    style={{ width: 18, height: 18, borderRadius: 4, background: c, border: c === 'transparent' ? '1px dashed #bfbfbf' : '1px solid rgba(0,0,0,0.15)', cursor: 'pointer' }}
                  />
                ))}
              </span>
            )}
          </div>
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            style={{ minHeight: 140, maxHeight: 300, overflowY: 'auto', padding: '8px 11px', outline: 'none', fontSize: 14, lineHeight: 1.5 }}
          />
        </div>
        {mode === 'forward' && atts.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 8 }}>
            <span style={{ fontSize: 12, color: '#595959' }}>Anexos que seguem:</span>
            {atts.map((a) => (
              <a key={a.id} href={`/api/archive/attachments/${email!.id}/${encodeURIComponent(a.id)}`} target="_blank" rel="noreferrer"
                style={{ fontSize: 12, color: '#262626', border: '1px solid #e8e8e8', background: '#fafafa', borderRadius: 4, padding: '2px 8px', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <PaperClipOutlined /> {a.name}
              </a>
            ))}
          </div>
        )}
        {mode !== 'forward' && email?.hasAttachments && (
          <div style={{ fontSize: 11, color: '#8c8c8c', marginTop: 6 }}>Numa resposta os anexos do original não seguem (só no reencaminhar).</div>
        )}
        <div style={{ marginTop: 10, borderTop: '1px solid #d9d9d9', paddingTop: 8 }}>
          <div style={{ fontSize: 12, color: '#595959', lineHeight: 1.5, marginBottom: 6 }}>
            <div style={{ fontWeight: 600, color: '#262626' }}>Mensagem original (segue por baixo do texto)</div>
            <div><b>De:</b> {email?.from}</div>
            <div><b>Enviado:</b> {email ? new Date(email.receivedAt).toLocaleString('pt-PT') : ''}</div>
            <div><b>Assunto:</b> {email?.subject}</div>
          </div>
          {original === null
            ? <div style={{ fontSize: 12, color: '#8c8c8c' }}>A carregar a mensagem original...</div>
            : original === ''
              ? <div style={{ fontSize: 12, color: '#8c8c8c' }}>Não foi possível mostrar a mensagem original aqui; segue na mesma no envio.</div>
              : <iframe title="Mensagem original" sandbox="" srcDoc={original}
                  style={{ width: '100%', height: 260, border: '1px solid #f0f0f0', borderRadius: 4, background: '#fff' }} />}
        </div>
      </Spin>
    </Modal>
  );
}

export default ComposeModal;
