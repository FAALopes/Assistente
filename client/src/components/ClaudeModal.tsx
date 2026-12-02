import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Input, Button, Spin, message } from 'antd';
import { DownloadOutlined, CopyOutlined } from '@ant-design/icons';
import type { Email, ClaudeRequest } from '../types';
import { getClaudeRequests, sendClaudeRequest, getClaudeRequest, getClaudeSources, sendClaudeOutbox } from '../api';

// "Enviar para Claude": write what you want done with this email; the steps and the answer show
// here and stay in the history (database), so they are the same on any PC.
export default function ClaudeModal({ email, onClose }: { email: Email | null; onClose: () => void }) {
  const [items, setItems] = useState<ClaudeRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [sources, setSources] = useState<string[] | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const emailId = email?.id || null;

  useEffect(() => {
    setItems([]); setPrompt('');
    if (!emailId) return;
    let off = false;
    setLoading(true);
    getClaudeRequests(emailId)
      .then((r) => { if (!off) setItems(r); })
      .catch(() => message.error('Erro ao carregar o histórico'))
      .finally(() => { if (!off) setLoading(false); });
    getClaudeSources().then((s) => { if (!off) setSources(s.map((x) => x.label)); }).catch(() => {});
    return () => { off = true; };
  }, [emailId]);

  // While a request is running, ask for its progress every 2 s
  const runningId = items.find((i) => i.status === 'running')?.id || null;
  useEffect(() => {
    if (!runningId) return;
    const t = setInterval(() => {
      getClaudeRequest(runningId)
        .then((r) => setItems((list) => list.map((i) => (i.id === r.id ? r : i))))
        .catch(() => {});
    }, 2000);
    return () => clearInterval(t);
  }, [runningId]);

  const last = items[items.length - 1];
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [items.length, last?.steps.length, last?.status]);

  const send = useCallback(async () => {
    const text = prompt.trim();
    if (!emailId || !text || sending) return;
    setSending(true);
    try {
      const { id } = await sendClaudeRequest(emailId, text);
      const r = await getClaudeRequest(id);
      setItems((list) => [...list, r]);
      setPrompt('');
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Erro ao enviar o pedido');
    } finally {
      setSending(false);
    }
  }, [emailId, prompt, sending]);

  const [sendingItem, setSendingItem] = useState<string | null>(null);
  const confirmSend = async (requestId: string, itemId: string) => {
    setSendingItem(itemId);
    try {
      await sendClaudeOutbox(requestId, itemId);
      message.success('Email enviado');
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Não foi enviado');
    } finally {
      getClaudeRequest(requestId).then((r) => setItems((list) => list.map((i) => (i.id === r.id ? r : i)))).catch(() => {});
      setSendingItem(null);
    }
  };

  const copy = (t: string) => navigator.clipboard.writeText(t).then(() => message.success('Copiado'), () => message.error('Não foi possível copiar'));
  const when = (d: string) => new Date(d).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <Modal
      title="Enviar para Claude"
      open={!!email}
      onCancel={onClose}
      footer={null}
      width={820}
      destroyOnClose
    >
      {email && (
        <div>
          <div style={{ fontSize: 12, color: '#595959', marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid #f0f0f0' }}>
            <div style={{ fontWeight: 600, color: '#000', fontSize: 13 }}>{email.subject || '(sem assunto)'}</div>
            <div>{email.from === 'unknown' ? '(sem remetente)' : email.from}</div>
            <div style={{ color: '#8c8c8c', marginTop: 2 }}>
              O Claude lê este email e os anexos{sources && sources.length > 0 ? ` e pode consultar (só leitura): ${sources.join(', ')}` : ''}. Envia email sozinho só para as tuas caixas; para outros destinatários pede-te confirmação. Não move nem apaga nada.
            </div>
          </div>

          <div style={{ maxHeight: '52vh', overflowY: 'auto', marginBottom: 10 }}>
            {loading && <div style={{ textAlign: 'center', padding: 16 }}><Spin /></div>}
            {!loading && items.length === 0 && (
              <div style={{ fontSize: 12, color: '#8c8c8c' }}>Ainda sem pedidos para este email.</div>
            )}
            {items.map((it) => (
              <div key={it.id} style={{ marginBottom: 14 }}>
                <div style={{ background: '#f5f5f5', borderRadius: 6, padding: '8px 10px', fontSize: 13, whiteSpace: 'pre-wrap' }}>
                  <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 2 }}>Pedido · {when(it.createdAt)}</div>
                  {it.prompt}
                </div>
                {it.steps.length > 0 && (
                  <div style={{ margin: '6px 0 6px 10px', fontSize: 12, color: '#595959' }}>
                    {it.steps.map((s, i) => (
                      <div key={i} style={{ color: s.kind === 'error' ? '#cf1322' : undefined, marginBottom: 2 }} title={s.detail || undefined}>
                        {s.kind === 'error' ? '✗' : '✓'} <span style={{ whiteSpace: 'pre-wrap' }}>{s.text}</span>
                        {s.detail && <div style={{ fontFamily: 'monospace', fontSize: 11, color: '#8c8c8c', marginLeft: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{s.detail}</div>}
                      </div>
                    ))}
                  </div>
                )}
                {it.status === 'running' && (
                  <div style={{ marginLeft: 10, fontSize: 12, color: '#8c8c8c' }}><Spin size="small" /> a trabalhar...</div>
                )}
                {it.status === 'error' && (
                  <div style={{ marginLeft: 10, fontSize: 13, color: '#cf1322' }}>Não foi possível concluir: {it.error}</div>
                )}
                {it.files.length > 0 && (
                  <div style={{ margin: '6px 0 6px 10px', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {it.files.map((f) => (
                      <Button key={f.id} size="small" icon={<DownloadOutlined />} href={`/api/claude/file/${f.id}`}>{f.name}</Button>
                    ))}
                  </div>
                )}
                {it.outbox.map((o) => (
                  <div key={o.id} style={{ margin: '6px 0', border: `1px solid ${o.status === 'sent' ? '#b7eb8f' : '#ffd591'}`, background: o.status === 'sent' ? '#f6ffed' : '#fffbe6', borderRadius: 6, padding: '8px 10px', fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <b>{o.status === 'sent' ? `Email enviado${o.sentAt ? ` · ${when(o.sentAt)}` : ''}` : 'Email preparado — ainda não enviado'}</b>
                      {o.status !== 'sent' && (
                        <Button type="primary" size="small" loading={sendingItem === o.id} onClick={() => confirmSend(it.id, o.id)}>Enviar</Button>
                      )}
                    </div>
                    <div><b>{o.mode === 'forward' ? 'Reencaminhar' : o.mode === 'replyAll' ? 'Responder a todos' : 'Responder'} para:</b> {o.to.join(', ')}{o.cc.length ? ` · Cc: ${o.cc.join(', ')}` : ''}</div>
                    <div><b>Assunto:</b> {o.subject}</div>
                    {o.files.length > 0 && <div><b>Anexos:</b> {o.files.map((f) => f.name).join(', ')}{o.mode === 'forward' ? ' (mais os anexos originais)' : ''}</div>}
                    <div style={{ whiteSpace: 'pre-wrap', marginTop: 4, color: '#434343' }}>{o.body}</div>
                    {o.status === 'error' && <div style={{ color: '#cf1322', marginTop: 4 }}>Falhou: {o.error}</div>}
                  </div>
                ))}
                {it.status === 'done' && (
                  <div style={{ border: '1px solid #e6f4ff', background: '#fafcff', borderRadius: 6, padding: '8px 10px', fontSize: 13, lineHeight: 1.55 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                      <span style={{ fontSize: 11, color: '#8c8c8c' }}>
                        Claude{it.finishedAt ? ` · ${when(it.finishedAt)}` : ''}
                      </span>
                      <Button type="text" size="small" icon={<CopyOutlined />} onClick={() => copy(it.answer || '')}>Copiar</Button>
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{it.answer}</div>
                  </div>
                )}
              </div>
            ))}
            <div ref={endRef} />
          </div>

          <Input.TextArea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="O que queres que o Claude faça com este email?"
            autoSize={{ minRows: 3, maxRows: 8 }}
            name="claude-pedido"
            autoComplete="off"
            disabled={sending || !!runningId}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
            <span style={{ fontSize: 11, color: '#8c8c8c' }}>Ctrl+Enter para enviar. Podes fechar a janela: o pedido continua e fica no histórico.</span>
            <Button type="primary" onClick={send} loading={sending} disabled={!prompt.trim() || !!runningId}>Enviar</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
