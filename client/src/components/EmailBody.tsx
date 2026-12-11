import { useEffect, useRef, useState } from 'react';
import { Button, Spin, message } from 'antd';
import { getEmailBody, setEmailRisk, type EmailRisk } from '../api';

// Warning shown above an email whose sender or links look like fraud
function RiskBanner({ risk, onSafe }: { risk: EmailRisk; onSafe: () => void }) {
  const high = risk.level === 'HIGH';
  return (
    <div style={{
      border: `1px solid ${high ? '#ff4d4f' : '#faad14'}`, background: high ? '#fff1f0' : '#fffbe6',
      borderRadius: 6, padding: '8px 12px', marginBottom: 10, fontSize: 13, lineHeight: 1.5,
    }}>
      <div style={{ fontWeight: 700, color: high ? '#a8071a' : '#874d00' }}>
        {high ? '⚠ Parece fraude: não cliques nos links' : '⚠ Atenção aos links deste email'}
      </div>
      <ul style={{ margin: '4px 0 6px', paddingLeft: 18 }}>
        {risk.reasons.map((r, i) => <li key={i}>{r}</li>)}
      </ul>
      <Button size="small" onClick={onSafe}>É seguro, retirar o aviso</Button>
    </div>
  );
}

// Plain-text emails: web and email addresses become clickable links (opened in a new tab)
function linkify(text: string) {
  const re = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g;
  return text.split(re).map((part, i) => {
    if (i % 2 === 0) return part;
    // Punctuation that closes the sentence is not part of the address
    const tail = (part.match(/[.,;:!?)\]'>]+$/) || [''])[0];
    const url = tail ? part.slice(0, -tail.length) : part;
    const href = url.includes('://') ? url : url.includes('@') ? `mailto:${url}` : `https://${url}`;
    return (
      <span key={i}>
        <a href={href} title={href} target="_blank" rel="noopener noreferrer" style={{ color: '#1677ff' }}>{url}</a>{tail}
      </span>
    );
  });
}

export default function EmailBody({ emailId, fallbackPreview, onRisk, onRecipients }: {
  emailId: string; fallbackPreview?: string | null;
  /** Result of the phishing check of this email (so the list can show or drop its warning) */
  onRisk?: (emailId: string, level: string, reasons: string[]) => void;
  /** Every To and Cc of the email, read from the mail server with the body */
  onRecipients?: (emailId: string, to: string[], cc: string[]) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [body, setBody] = useState<{ contentType: 'html' | 'text'; content: string; risk?: EmailRisk | null } | null>(null);
  const onRiskRef = useRef(onRisk);
  onRiskRef.current = onRisk;
  const onRecipientsRef = useRef(onRecipients);
  onRecipientsRef.current = onRecipients;
  const [err, setErr] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setBody(null); setErr(null);
    getEmailBody(emailId)
      .then((b) => { if (!cancelled) { setBody(b); onRecipientsRef.current?.(emailId, b.to || [], b.cc || []); if (b.risk) onRiskRef.current?.(emailId, b.risk.level, b.risk.reasons); } })
      .catch((e) => { if (!cancelled) setErr(e?.response?.data?.error || e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [emailId]);

  // When HTML body arrives, write it into the iframe via srcdoc + sandbox (no scripts, no top-level nav)
  useEffect(() => {
    if (!body || body.contentType !== 'html' || !iframeRef.current) return;
    const html = `<!doctype html><html><head><meta charset="utf-8">
      <base target="_blank">
      <style>
        body{font:13px -apple-system,Segoe UI,Roboto,sans-serif;color:#222;margin:0;padding:8px;background:#fff;word-wrap:break-word;overflow-wrap:break-word}
        img{max-width:100%;height:auto}
        a{color:#1677ff;word-break:break-all}
        table{max-width:100% !important;}
        blockquote{border-left:3px solid #ddd;margin:8px 0;padding-left:10px;color:#666}
        pre{white-space:pre-wrap;word-wrap:break-word}
      </style>
    </head><body>${body.content}</body></html>`;
    const iframe = iframeRef.current;
    iframe.srcdoc = html;
    // Auto-size to content after load
    const resize = () => {
      try {
        const h = iframe.contentDocument?.body?.scrollHeight;
        if (h) iframe.style.height = h + 20 + 'px';
        // Hovering a link shows where it really goes
        iframe.contentDocument?.querySelectorAll('a[href]').forEach((a) => {
          const href = a.getAttribute('href') || '';
          if (/^https?:/i.test(href)) a.setAttribute('title', href);
        });
      } catch { /* cross-origin — skip */ }
    };
    iframe.onload = resize;
    const t = setTimeout(resize, 400);
    return () => { clearTimeout(t); };
  }, [body]);

  if (loading) return <div style={{ padding: 20, textAlign: 'center' }}><Spin /></div>;
  if (err) {
    return (
      <div>
        <div style={{ fontSize: 12, color: '#c00', marginBottom: 8 }}>Nao foi possivel carregar o conteudo: {err}</div>
        <div style={{ fontSize: 13, color: '#555', whiteSpace: 'pre-wrap' }}>{fallbackPreview || ''}</div>
      </div>
    );
  }
  if (!body) return null;

  const risk = body.risk && (body.risk.level === 'HIGH' || body.risk.level === 'MEDIUM') ? body.risk : null;
  const markSafe = async () => {
    try {
      await setEmailRisk(emailId, true);
      setBody((b) => (b ? { ...b, risk: null } : b));
      onRiskRef.current?.(emailId, 'SAFE', []);
    } catch (e: any) {
      message.error(e?.response?.data?.error || 'Não ficou guardado');
    }
  };
  const banner = risk ? <RiskBanner risk={risk} onSafe={markSafe} /> : null;

  if (body.contentType === 'html') {
    return (
      <>
        {banner}
        <iframe
          ref={iframeRef}
          sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          style={{ width: '100%', border: 'none', background: '#fff' }}
          title="Email body"
        />
      </>
    );
  }
  return (
    <>
      {banner}
      <div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{linkify(body.content)}</div>
    </>
  );
}
