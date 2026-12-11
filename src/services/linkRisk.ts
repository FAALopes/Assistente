// Phishing check by rules: looks at who the email says it is from and where its links point.
// No link is ever opened. Result: a level (NONE / MEDIUM / HIGH) and the reasons, in Portuguese.

export type RiskLevel = 'NONE' | 'MEDIUM' | 'HIGH';
export interface RiskResult { level: RiskLevel; score: number; reasons: string[] }

// Brands that phishing imitates, with the domains they really send from.
// `cs: true` = the keyword must appear exactly like this (short words that are also common words).
const BRANDS: { name: string; kw: string[]; cs?: boolean; domains: string[] }[] = [
  { name: 'EPAL', kw: ['epal'], domains: ['epal.pt', 'adp.pt'] },
  { name: 'EDP', kw: ['edp'], domains: ['edp.pt', 'edp.com', 'edpcomercial.pt', 'e-redes.pt'] },
  { name: 'Galp', kw: ['galp'], domains: ['galp.com', 'galp.pt', 'galpenergia.com'] },
  { name: 'Endesa', kw: ['endesa'], domains: ['endesa.pt', 'endesa.com', 'endesa.es'] },
  { name: 'Iberdrola', kw: ['iberdrola'], domains: ['iberdrola.pt', 'iberdrola.com', 'iberdrola.es'] },
  { name: 'Goldenergy', kw: ['goldenergy'], domains: ['goldenergy.pt'] },
  { name: 'CTT', kw: ['CTT'], cs: true, domains: ['ctt.pt', 'cttexpresso.pt'] },
  { name: 'MB WAY', kw: ['mb way', 'mbway', 'multibanco'], domains: ['mbway.pt', 'sibs.pt', 'sibs.com', 'multibanco.pt'] },
  { name: 'Millennium bcp', kw: ['millennium', 'millenniumbcp'], domains: ['millenniumbcp.pt'] },
  { name: 'Caixa Geral de Depósitos', kw: ['caixa geral', 'caixadirecta', 'caixa directa', 'CGD'], domains: ['cgd.pt'] },
  { name: 'Novo Banco', kw: ['novo banco', 'novobanco'], domains: ['novobanco.pt'] },
  { name: 'Santander', kw: ['santander'], domains: ['santander.pt', 'santander.com', 'santandertotta.pt', 'santanderconsumer.pt', 'aegon-santander.pt', 'santander.es', 'santander.co.uk'] },
  { name: 'BPI', kw: ['BPI'], cs: true, domains: ['bancobpi.pt', 'bpi.pt', 'bpinet.pt'] },
  { name: 'Montepio', kw: ['montepio'], domains: ['montepio.pt', 'bancomontepio.pt', 'montepio.org'] },
  { name: 'Crédito Agrícola', kw: ['credito agricola'], domains: ['creditoagricola.pt'] },
  { name: 'ActivoBank', kw: ['activobank'], domains: ['activobank.pt'] },
  { name: 'Autoridade Tributária', kw: ['autoridade tributaria', 'portal das financas'], domains: ['portaldasfinancas.gov.pt', 'at.gov.pt', 'gov.pt'] },
  { name: 'Segurança Social', kw: ['seguranca social'], domains: ['seg-social.pt', 'gov.pt'] },
  { name: 'MEO', kw: ['MEO'], cs: true, domains: ['meo.pt', 'altice.pt', 'telecom.pt', 'ptempresas.pt'] },
  { name: 'Vodafone', kw: ['vodafone'], domains: ['vodafone.pt', 'vodafone.com'] },
  { name: 'Via Verde', kw: ['via verde', 'viaverde'], domains: ['viaverde.pt'] },
  { name: 'PayPal', kw: ['paypal'], domains: ['paypal.com', 'paypal.pt'] },
  { name: 'Microsoft', kw: ['microsoft', 'office 365', 'office365', 'onedrive', 'sharepoint'], domains: ['microsoft.com', 'office.com', 'office365.com', 'outlook.com', 'live.com', 'microsoftonline.com', 'onmicrosoft.com', 'sharepointonline.com', 'sharepoint.com', 'linkedin.com', 'github.com', 'azure.com', 'msn.com', 'xbox.com', 'skype.com', 'microsoft', 'windows.net', 'office.net', 'aka.ms'] },
  { name: 'Apple', kw: ['apple', 'icloud'], domains: ['apple.com', 'icloud.com'] },
  { name: 'Amazon', kw: ['amazon'], domains: ['amazon.com', 'amazon.es', 'amazon.co.uk', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazonaws.com', 'amazon.com.br', 'audible.com', 'primevideo.com'] },
  { name: 'Netflix', kw: ['netflix'], domains: ['netflix.com'] },
  { name: 'DHL', kw: ['DHL'], cs: true, domains: ['dhl.com', 'dhl.pt', 'dhl.de', 'dhlparcel.pt', 'dhl-news.com'] },
  { name: 'FedEx', kw: ['fedex'], domains: ['fedex.com'] },
  { name: 'DPD', kw: ['DPD'], cs: true, domains: ['dpd.pt', 'dpd.com', 'dpdgroup.com'] },
  { name: 'Revolut', kw: ['revolut'], domains: ['revolut.com'] },
  { name: 'Binance', kw: ['binance'], domains: ['binance.com'] },
  { name: 'Coinbase', kw: ['coinbase'], domains: ['coinbase.com'] },
  { name: 'Facebook', kw: ['facebook', 'meta business'], domains: ['facebook.com', 'facebookmail.com', 'meta.com', 'fb.com', 'metamail.com'] },
  { name: 'Instagram', kw: ['instagram'], domains: ['instagram.com', 'facebookmail.com', 'meta.com'] },
  { name: 'DocuSign', kw: ['docusign'], domains: ['docusign.net', 'docusign.com'] },
  { name: 'Dropbox', kw: ['dropbox'], domains: ['dropbox.com', 'dropboxmail.com'] },
  { name: 'WeTransfer', kw: ['wetransfer'], domains: ['wetransfer.com'] },
  { name: 'Spotify', kw: ['spotify'], domains: ['spotify.com'] },
];

const SHORTENERS = new Set(['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'cutt.ly', 'rebrand.ly', 'shorturl.at', 'tiny.cc', 'rb.gy', 't.ly', 'buff.ly', 'lnkd.in', 's.id', 'shorturl.com', 'urlz.fr']);
const BAD_TLDS = new Set(['zip', 'top', 'xyz', 'click', 'cfd', 'icu', 'buzz', 'rest', 'sbs', 'tk', 'ml', 'gq', 'cf', 'ga', 'quest', 'mov', 'cyou', 'monster']);
// Mailing platforms whose tracking links legitimately differ from the address shown
const TRACKERS = ['list-manage.com', 'mailchimp.com', 'mailchi.mp', 'sendgrid.net', 'hubspotlinks.com', 'hubspotemail.net', 'hs-sites.com', 'hubspot.com', 'mailjet.com', 'mjt.lu', 'sendinblue.com', 'brevo.com', 'sibforms.com', 'klclick.com', 'klaviyomail.com', 'createsend.com', 'mandrillapp.com', 'amazonses.com', 'awstrack.me', 'urldefense.com', 'proofpoint.com', 'e-goi.com', 'egoiapp.com', 'exct.net', 'salesforce.com', 'pardot.com', 'mailerlite.com', 'mlsend.com', 'activehosted.com', 'acemlna.com', 'sparkpostmail.com', 'mailgun.org', 'customeriomail.com', 'substack.com', 'google.com', 'cmail19.com', 'cmail20.com', 'rs6.net', 'constantcontact.com', 'getresponse.com', 'emltrk.com', 'beehiiv.com', 'intercom-mail.com', 'zendesk.com', 'freshdesk.com', 'pipedrive.email', 'pipedrive.com'];
// Sending services and free hosting that anyone can use in minutes without a domain of their own
const THROWAWAY_SENDERS = ['azurecomm.net', 'amazonses.com', 'sendgrid.net', 'mailgun.org', 'firebaseapp.com', 'web.app', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev'];
const FREE_HOSTING = ['web.app', 'firebaseapp.com', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'r2.dev', 'weebly.com', 'wixsite.com', 'blogspot.com', 'godaddysites.com', 'glitch.me', 'replit.app', 'webflow.io', 'framer.app', 'azurewebsites.net', 'web.core.windows.net', 'blob.core.windows.net', 'storage.googleapis.com', 'cloudfront.net', 'ngrok.io', 'ngrok-free.app', 'trycloudflare.com'];
const RANDOM_HOST = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}|[0-9a-f]{20,}/i;
const PARCEL = /\b(pacote|encomenda|rastreio|rastreamento|remessa|postagem|objeto postal|entrega pendente|tracking|parcel|shipment|package|alfandega)\b/i;
const CARRIERS = ['ctt.pt', 'cttexpresso.pt', 'dhl.com', 'dhl.pt', 'dhl.de', 'dpd.pt', 'dpd.com', 'ups.com', 'fedex.com', 'gls-group.eu', 'gls-portugal.pt', 'mrw.pt', 'mrw.es', 'nacex.pt', 'nacex.es', 'seur.com', 'seur.pt', 'chronopost.pt', 'vasp.pt', 'correos.es', 'correios.com.br', 'tnt.com', 'paack.co', 'amazon.es', 'amazon.com'];
const COMMON_TLDS = new Set(['com', 'pt', 'net', 'org', 'eu', 'es', 'uk', 'br', 'de', 'fr', 'it', 'io', 'co', 'info', 'gov', 'edu', 'us', 'biz', 'app', 'me', 'nl', 'be', 'ch', 'za', 'ao', 'mz', 'cv', 'ie', 'lu', 'at', 'se', 'dk', 'pl', 'ca', 'au', 'online', 'site', 'store', 'shop', 'tech', 'dev', 'ai', 'cloud']);
const TWO_LEVEL = /^(co|com|org|net|gov|edu|ac|gob|nom|ind|inf)$/;
const URGENCY = /\b(confirm\w*|valid\w*|verifi\w*|verify|atualiz\w*|actualiz\w*|update your|pagar|pagamento|payment|regulariz\w*|suspens\w*|suspend\w*|bloque\w*|expir\w*|palavra-passe|password|iniciar sess\w*|log ?in|reembolso|refund|d[ií]vida|penhora|encomenda retida|taxa alfandeg\w*)\b/i;

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const decode = (s: string) => s.replace(/&amp;/gi, '&').replace(/&#x3d;/gi, '=').replace(/&#61;/g, '=').replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');

function hasWord(text: string, kw: string, caseSensitive?: boolean): boolean {
  const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${esc}([^A-Za-z0-9]|$)`, caseSensitive ? '' : 'i').test(caseSensitive ? text : plain(text));
}

/** "mail.sub.example.co.uk" -> "example.co.uk" */
export function baseDomain(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  const p = h.split('.');
  if (p.length <= 2) return h;
  const n = p[p.length - 1].length === 2 && TWO_LEVEL.test(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join('.');
}
const within = (host: string, domains: string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

function hostOf(url: string): string | null {
  try {
    let u = new URL(url.trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    // Unwrap link protection (Outlook Safe Links, Google redirect)
    const inner = u.hostname.endsWith('safelinks.protection.outlook.com') ? u.searchParams.get('url')
      : (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === '/url') ? (u.searchParams.get('q') || u.searchParams.get('url')) : null;
    if (inner) { try { u = new URL(inner); } catch { /* keep the outer one */ } }
    return u.hostname.toLowerCase();
  } catch { return null; }
}

interface Link { host: string; text: string }

function linksOf(content: string, isHtml: boolean): Link[] {
  const out: Link[] = [];
  if (isHtml) {
    const re = /<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) && out.length < 400) {
      const host = hostOf(decode(m[1] ?? m[2] ?? m[3] ?? ''));
      if (!host) continue;
      const text = decode((m[4] || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
      // A phone number in a signature that Outlook turned into a link ("http://6.190.154.105/")
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && /^[+\d\s().\-/]{6,}$/.test(text)) continue;
      out.push({ host, text });
    }
  } else {
    for (const u of content.match(/https?:\/\/[^\s<>"')\]]+/gi) || []) {
      const host = hostOf(u);
      if (host) out.push({ host, text: '' });
      if (out.length >= 400) break;
    }
  }
  return out;
}

/** Domain written in the visible text of a link ("www.banco.pt", "https://banco.pt/login"), if any */
function shownDomain(text: string): string | null {
  const m = text.trim().match(/^(https?:\/\/)?((?:[a-z0-9-]+\.)+([a-z]{2,}))(?:[/:?#]\S*)?$/i);
  if (!m) return null;
  // Without "http://" or "www." it must end like a web address: file names ("mapa.xlsx") and
  // pieces of names ("joao.silva") are not addresses
  const host = m[2].toLowerCase();
  if (!m[1] && !host.startsWith('www.') && !COMMON_TLDS.has(m[3].toLowerCase())) return null;
  return host;
}

/** Looks like a known brand's domain without being it ("paypa1.com", "epal-fatura.com", "paypal.login-x.com") */
function lookalike(host: string): string | null {
  if (host.startsWith('xn--') || host.includes('.xn--')) return 'usa caracteres especiais para imitar outro endereço';
  const norm = host.replace(/0/g, 'o').replace(/[1!|]/g, 'l').replace(/3/g, 'e').replace(/5/g, 's').replace(/rn/g, 'm').replace(/vv/g, 'w');
  for (const b of BRANDS) {
    if (within(host, b.domains)) return null;
  }
  for (const b of BRANDS) {
    // Only the brand's main address is compared (the others include everyday words like "live" or "office")
    const label = b.domains[0].split('.')[0];
    if (label.length < 4) continue;
    // The ending is left out: ".microsoft", ".apple", ".amazon" are endings owned by the brands themselves
    const labels = host.split('.').slice(0, -1);
    const nl = norm.split('.').slice(0, -1);
    if (nl.some((l, i) => l === label && labels[i] !== label)) return `imita o endereço de ${b.name}`;
    if (labels.some((l) => l === label || l.startsWith(`${label}-`) || l.endsWith(`-${label}`) || l.includes(`-${label}-`))) return `usa o nome ${b.name} mas não é o endereço oficial`;
  }
  return null;
}

export function analyseEmail(input: { from: string; subject?: string | null; content: string; contentType: 'html' | 'text' }): RiskResult {
  const reasons: string[] = [];
  let score = 0;
  const add = (pts: number, why: string) => { score += pts; if (!reasons.includes(why)) reasons.push(why); };

  const fm = input.from.match(/^(.*)<([^<>]+)>\s*$/);
  const fromName = (fm ? fm[1] : '').replace(/["']/g, '').trim();
  const fromEmail = (fm ? fm[2] : input.from).trim().toLowerCase();
  const senderHost = fromEmail.includes('@') ? fromEmail.split('@').pop()! : '';
  const senderBase = senderHost ? baseDomain(senderHost) : '';
  const subject = input.subject || '';
  const isHtml = input.contentType === 'html';
  const text = isHtml ? decode(input.content.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')) : input.content;
  const links = linksOf(input.content, isHtml);

  // 1) Says it is a brand, comes from somewhere else
  if (senderHost) {
    let named = false;
    for (const b of BRANDS) {
      if (within(senderHost, b.domains)) continue;
      if (fromName && b.kw.some((k) => hasWord(fromName, k, b.cs))) {
        add(3, `O remetente diz ser "${b.name}" mas o email vem de ${senderBase}`);
        named = true;
        break;
      }
    }
    if (!named) {
      for (const b of BRANDS) {
        if (within(senderHost, b.domains)) continue;
        if (b.kw.some((k) => hasWord(subject, k, b.cs))) { add(1, `O assunto fala de "${b.name}" mas o email vem de ${senderBase}`); break; }
      }
    }
    const la = lookalike(senderHost);
    if (la) add(3, `O endereço do remetente (${senderHost}) ${la}`);
    // Sent from a throwaway technical address instead of a company's own domain
    const throwaway = within(senderHost, THROWAWAY_SENDERS);
    const random = RANDOM_HOST.test(senderHost);
    if (throwaway || random) {
      add(throwaway && random ? 3 : 2, `Vem de um endereço técnico descartável (${random ? `…${senderBase}` : senderHost}), não do domínio de uma empresa`);
    }
    // Parcel story from someone who is not a carrier (only counts together with something else)
    if (score > 0 && !within(senderHost, CARRIERS) && PARCEL.test(plain(`${subject} ${text}`))) {
      add(1, 'Fala de uma encomenda ou entrega mas não vem de uma transportadora conhecida');
    }
  }

  // 2) Where the links go
  const seen = new Set<string>();
  let mismatch = false;
  for (const l of links) {
    const base = baseDomain(l.host);
    if (!mismatch) {
      const shown = shownDomain(l.text);
      if (shown && baseDomain(shown) !== base && !within(l.host, TRACKERS)) {
        add(2, `Um link mostra "${shown}" mas leva para ${l.host}`);
        mismatch = true;
      }
    }
    if (seen.has(l.host)) continue;
    seen.add(l.host);
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(l.host)) add(3, `Um link aponta para um endereço numérico (${l.host})`);
    else if (SHORTENERS.has(base)) add(1, `Tem um link encurtado (${base}), que esconde o destino`);
    else {
      const la = lookalike(l.host);
      if (la) add(3, `Um link aponta para ${l.host}, que ${la}`);
      else if (BAD_TLDS.has(l.host.split('.').pop() || '')) add(2, `Um link aponta para ${l.host}, um tipo de endereço muito usado em fraudes`);
      else if (within(l.host, FREE_HOSTING) && senderBase && !within(l.host, [senderBase])) add(2, `Um link aponta para alojamento gratuito (${l.host}), muito usado em fraudes`);
    }
  }

  // 3) Asks for an action through a link: makes a real sign worse, never raises a warning from a
  // weak one (a shortened map link in a signature, a brand named in the subject of a reply)
  if (links.length > 0 && score >= 2 && URGENCY.test(plain(`${subject} ${text}`))) {
    add(1, 'Pede uma ação (confirmar, validar, pagar ou entrar) através de um link');
  }

  const level: RiskLevel = score >= 4 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'NONE';
  return { level, score, reasons: level === 'NONE' ? [] : reasons.slice(0, 5) };
}
