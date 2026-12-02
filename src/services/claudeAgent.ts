import Anthropic from '@anthropic-ai/sdk';
import { prisma } from '../index';
import { getRawMime, sendComposed } from './mailService';
import { convertToDocx, legacyDocText, LEGACY_WORD } from './officeConvert';
import { startSyncJob } from './syncJob';
import { randomUUID } from 'crypto';
import { getValidToken, fetchMessageBody } from './graphService';
import { fetchImapMessageBody, parseExternalId } from './imapService';
import { listAttachments, getAttachmentBytes } from './graphAttachments';
import { listSources, describeTables, runSelect } from './externalDb';
import { docxToText, fillDocx, Replacement } from './docxFill';

// "Enviar para Claude": the user right-clicks an email and writes what they want done with it.
// Claude gets the email (body + attachments) and tools to read the user's other apps (read-only)
// and to fill Word templates. Nothing here sends, moves or deletes mail.

const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const MAX_TURNS = 30;
const MAX_ATTACH_BYTES = 20 * 1024 * 1024; // all attachments together
const MAX_BODY_CHARS = 150000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || '' });

interface Att { name: string; contentType: string; buffer: Buffer; convertedFrom?: string; legacyText?: string }
export interface OutboxItem {
  id: string; mode: 'reply' | 'replyAll' | 'forward'; to: string[]; cc: string[]; subject: string; body: string;
  files: { id: string; name: string }[]; status: 'pending' | 'sent' | 'error'; error?: string; sentAt?: string;
}
export interface Step { at: string; kind: 'info' | 'tool' | 'error'; text: string; detail?: string }

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function loadBody(email: { accountId: string; externalId: string; bodyPreview: string | null }, provider: string): Promise<string> {
  let body: { contentType: 'html' | 'text'; content: string } | null = null;
  if (provider === 'MICROSOFT') {
    body = await fetchMessageBody(await getValidToken(email.accountId), email.externalId);
  } else if (provider === 'IMAP') {
    const p = parseExternalId(email.externalId);
    if (p) body = await fetchImapMessageBody(email.accountId, p.folder, p.uid);
  }
  if (!body) return email.bodyPreview || '';
  // Inline images come as data: URIs; they are not text
  const raw = body.content.replace(/src="data:[^"]+"/gi, 'src=""');
  return body.contentType === 'html' ? htmlToText(raw) : raw;
}

async function loadAttachments(email: { accountId: string; externalId: string }, provider: string): Promise<Att[]> {
  if (provider === 'IMAP') {
    const { simpleParser } = await import('mailparser');
    const p: any = await simpleParser(await getRawMime(email.accountId, email.externalId));
    return (p.attachments || []).filter((a: any) => !a.related)
      .map((a: any, i: number) => ({ name: a.filename || `anexo-${i + 1}`, contentType: a.contentType || 'application/octet-stream', buffer: a.content as Buffer }));
  }
  if (provider !== 'MICROSOFT') return [];
  const out: Att[] = [];
  for (const a of (await listAttachments(email.accountId, email.externalId)).filter((x) => !x.isInline)) {
    out.push(await getAttachmentBytes(email.accountId, email.externalId, a.id));
  }
  return out;
}

/** Old Word formats become .docx (readable and fillable); if that fails, at least their text is read. */
async function modernise(atts: Att[], notes: string[]): Promise<Att[]> {
  const out: Att[] = [];
  for (const a of atts) {
    if (!LEGACY_WORD.test(a.name)) { out.push(a); continue; }
    try {
      const buffer = await convertToDocx(a.buffer, a.name);
      out.push({ name: a.name.replace(/\.[a-z0-9]+$/i, '.docx'), contentType: DOCX, buffer, convertedFrom: a.name });
    } catch (e: any) {
      console.error('[claude] conversion failed:', a.name, e?.message);
      let legacyText: string | undefined;
      try { legacyText = await legacyDocText(a.buffer); } catch { /* not a readable .doc */ }
      notes.push(`Não consegui converter "${a.name}" para .docx (${e?.message || 'erro'})${legacyText ? '; li só o texto' : ''}.`);
      out.push({ ...a, legacyText });
    }
  }
  return out;
}

const kind = (a: Att): 'pdf' | 'image' | 'docx' | 'legacy' | 'text' | 'other' => {
  const n = a.name.toLowerCase();
  if (a.legacyText !== undefined) return 'legacy';
  if (a.contentType === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (/^image\/(png|jpeg|gif|webp)$/i.test(a.contentType)) return 'image';
  if (a.contentType === DOCX || n.endsWith('.docx')) return 'docx';
  if (/^text\//i.test(a.contentType) || /\.(txt|csv|md|json|xml|html?)$/.test(n)) return 'text';
  return 'other';
};

/** The email as content blocks: headers + body, then each attachment in a form Claude can read. */
async function emailBlocks(email: any, atts: Att[], body: string, notes: string[]): Promise<any[]> {
  const blocks: any[] = [];
  const list = atts.map((a, i) => `  ${i + 1}. ${a.name} (${a.contentType}, ${Math.round(a.buffer.length / 1024)} KB)`).join('\n');
  let text = body;
  if (text.length > MAX_BODY_CHARS) {
    text = text.slice(0, MAX_BODY_CHARS);
    notes.push(`O corpo do email é muito longo: só os primeiros ${MAX_BODY_CHARS} caracteres foram enviados.`);
  }
  blocks.push({
    type: 'text',
    text: `<email>\nDe: ${email.from}\nPara: ${email.to || ''}\nData: ${email.receivedAt.toISOString()}\nCaixa: ${email.account?.email || ''}\nAssunto: ${email.subject || '(sem assunto)'}\nAnexos:\n${list || '  (nenhum)'}\n\nCorpo:\n${text}\n</email>`,
  });
  let used = 0;
  for (let i = 0; i < atts.length; i++) {
    const a = atts[i];
    const k = kind(a);
    const label = `Anexo ${i + 1}: ${a.name}`;
    if (k === 'other') { blocks.push({ type: 'text', text: `${label} — formato que não consigo abrir (${a.contentType}).` }); continue; }
    if (used + a.buffer.length > MAX_ATTACH_BYTES) {
      notes.push(`O anexo "${a.name}" não foi enviado: os anexos juntos passam os 20 MB.`);
      blocks.push({ type: 'text', text: `${label} — NÃO incluído (limite de tamanho).` });
      continue;
    }
    used += a.buffer.length;
    try {
      if (k === 'pdf') {
        blocks.push({ type: 'text', text: `${label} (PDF):` });
        blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.buffer.toString('base64') } });
      } else if (k === 'image') {
        blocks.push({ type: 'text', text: `${label} (imagem):` });
        blocks.push({ type: 'image', source: { type: 'base64', media_type: a.contentType.toLowerCase(), data: a.buffer.toString('base64') } });
      } else if (k === 'docx') {
        blocks.push({ type: 'text', text: `${label} (Word .docx${a.convertedFrom ? `, convertido por mim a partir de "${a.convertedFrom}"` : ''}; pode ser preenchido) — texto do documento:\n<anexo>\n${await docxToText(a.buffer)}\n</anexo>` });
      } else if (k === 'legacy') {
        blocks.push({ type: 'text', text: `${label} (Word antigo; a conversão para .docx falhou, por isso só tenho o texto e NÃO o posso preencher) — texto:\n<anexo>\n${a.legacyText}\n</anexo>` });
      } else {
        blocks.push({ type: 'text', text: `${label} — conteúdo:\n<anexo>\n${a.buffer.toString('utf8')}\n</anexo>` });
      }
    } catch (e: any) {
      notes.push(`Não consegui ler o anexo "${a.name}": ${e?.message || 'erro'}`);
      blocks.push({ type: 'text', text: `${label} — não foi possível ler.` });
    }
  }
  return blocks;
}

function systemPrompt(): string {
  const sources = listSources();
  const src = sources.length
    ? sources.map((s) => `- "${s.key}": ${s.label} — ${s.about}`).join('\n')
    : '(nenhuma fonte de dados configurada)';
  return `És o assistente de email do utilizador, dentro da aplicação "Assistente" (o painel onde ele trata o correio das suas várias empresas). Ele clicou com o botão direito num email e escreveu um pedido; o email e os anexos vêm na primeira mensagem.

O que podes fazer:
- Ler o email e os anexos (PDF, imagens, Word e texto chegam-te já abertos).
- Consultar, só para leitura, as bases de dados das outras aplicações dele, com as ferramentas bd_tabelas e bd_consulta. Fontes disponíveis:
${src}
- Preencher um documento Word que venha em anexo, com a ferramenta preencher_docx; o ficheiro fica disponível para ele descarregar. Os Word antigos (.doc) chegam-te já convertidos para .docx: trata-os como qualquer .docx, e para devolver só a conversão chama preencher_docx sem substituições.
- Enviar email com a ferramenta enviar_email (resposta ou reencaminhamento deste email, com ficheiros que tenhas criado). Para as caixas de correio dele próprio o email sai logo; para qualquer outro destinatário fica preparado na janela e só sai quando ele carregar em Enviar. Diz sempre qual dos dois aconteceu, e nunca digas que um email foi enviado sem a ferramenta o ter confirmado.

O que não podes fazer: mover ou apagar emails, nem alterar dados em nenhuma aplicação. Se o pedido exigir isso, faz o que for possível e diz claramente o que fica por fazer à mão.

Como trabalhar: faz o que ele pede com as ferramentas que tens, sem lhe devolver trabalho que podes fazer tu. Se algo não for possível, diz porquê numa frase e propõe a alternativa mais próxima. Confere contas e datas antes de as afirmares (conta os dias um a um se for preciso).

Dados das bases:
- Não conheces o esquema de antemão: começa por bd_tabelas e depois consulta. Os nomes das tabelas e colunas podem estar em português ou inglês.
- Uma pessoa ou empresa pode ter vários registos parecidos: se a identificação não for inequívoca (dois funcionários com o mesmo nome, empresa errada), mostra os candidatos e pergunta, em vez de escolher.
- Nunca inventes um dado. O que não encontrares fica por preencher e é listado na resposta como "em falta".

Modelos Word: lê o texto do modelo, decide que trechos substituir e chama preencher_docx uma vez com todas as substituições. Cada "procurar" tem de ser texto exato do documento, com contexto suficiente para ser único (por exemplo "Nome: ________" e não só "________"). Confere as contagens que a ferramenta devolve: 0 significa que o texto não foi encontrado.

Resposta final:
- Em português de Portugal, direta, em texto simples (sem Markdown: a janela mostra o texto tal como o escreves).
- Começa pelo resultado. Depois, de onde veio cada dado (tabela/registo), o que ficou em falta e o que ele deve conferir.
- Se redigires uma resposta ao email, põe-na num bloco à parte, pronta a copiar.`;
}

const TOOLS: any[] = [
  {
    name: 'bd_tabelas',
    description: 'Lista as tabelas (e colunas) que podes ler numa fonte de dados. Chama isto antes da primeira consulta a uma fonte.',
    input_schema: { type: 'object', properties: { fonte: { type: 'string', description: 'Chave da fonte, por exemplo "manager".' } }, required: ['fonte'], additionalProperties: false },
  },
  {
    name: 'bd_consulta',
    description: 'Executa UMA consulta SELECT de PostgreSQL numa fonte de dados (só leitura, 15 s, no máximo 200 linhas). Pede só as colunas de que precisas e filtra (ILIKE para nomes).',
    input_schema: {
      type: 'object',
      properties: { fonte: { type: 'string' }, sql: { type: 'string', description: 'Uma instrução SELECT (ou WITH ... SELECT), sem ponto e vírgula.' } },
      required: ['fonte', 'sql'], additionalProperties: false,
    },
  },
  {
    name: 'preencher_docx',
    description: 'Preenche um anexo Word (.docx) do email substituindo trechos de texto, mantendo a formatação do documento, e guarda o resultado como ficheiro para o utilizador descarregar. Devolve quantas vezes cada substituição foi aplicada.',
    input_schema: {
      type: 'object',
      properties: {
        anexo: { type: 'integer', description: 'Número do anexo, como aparece na lista do email (1, 2, ...).' },
        nome_ficheiro: { type: 'string', description: 'Nome do ficheiro a criar, terminado em .docx.' },
        substituicoes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              procurar: { type: 'string', description: 'Texto exato do documento, dentro de um só parágrafo.' },
              substituir: { type: 'string' },
              todas: { type: 'boolean', description: 'true para substituir todas as ocorrências; por omissão só a primeira.' },
            },
            required: ['procurar', 'substituir'], additionalProperties: false,
          },
        },
      },
      required: ['anexo', 'nome_ficheiro', 'substituicoes'], additionalProperties: false,
    },
  },
  {
    name: 'enviar_email',
    description: 'Envia um email a partir da caixa que recebeu este email, como resposta ou reencaminhamento dele (o histórico segue por baixo do teu texto). Se todos os destinatários forem caixas do próprio utilizador, sai de imediato; caso contrário fica preparado e só sai quando o utilizador carregar em Enviar. O resultado diz qual dos dois aconteceu.',
    input_schema: {
      type: 'object',
      properties: {
        modo: { type: 'string', enum: ['responder', 'responder_todos', 'reencaminhar'], description: '"reencaminhar" leva também os anexos originais do email; "responder" não.' },
        para: { type: 'array', items: { type: 'string' }, description: 'Endereços de email. Para "o meu email" usa a caixa que recebeu este email (campo Caixa).' },
        cc: { type: 'array', items: { type: 'string' } },
        assunto: { type: 'string' },
        corpo: { type: 'string', description: 'Texto simples do email (sem HTML nem Markdown).' },
        anexar: { type: 'array', items: { type: 'string' }, description: 'Nomes de ficheiros criados nesta conversa (por preencher_docx) a juntar em anexo.' },
      },
      required: ['modo', 'para', 'assunto', 'corpo'], additionalProperties: false,
    },
  },
];

async function addStep(id: string, steps: Step[], kindOf: Step['kind'], text: string, detail?: string) {
  steps.push({ at: new Date().toISOString(), kind: kindOf, text, ...(detail ? { detail: detail.slice(0, 4000) } : {}) });
  await prisma.claudeRequest.update({ where: { id }, data: { steps: steps as any } }).catch(() => {});
}

async function runTool(id: string, steps: Step[], atts: Att[], name: string, input: any): Promise<string> {
  if (name === 'bd_tabelas') {
    await addStep(id, steps, 'tool', `A ver as tabelas de "${input.fonte}"`);
    return describeTables(String(input.fonte));
  }
  if (name === 'bd_consulta') {
    await addStep(id, steps, 'tool', `Consulta a "${input.fonte}"`, String(input.sql));
    return runSelect(String(input.fonte), String(input.sql));
  }
  if (name === 'preencher_docx') {
    const a = atts[Number(input.anexo) - 1];
    if (!a) throw new Error(`Não existe o anexo n.º ${input.anexo}.`);
    if (kind(a) !== 'docx') throw new Error(`O anexo "${a.name}" não é um .docx; só documentos Word (.docx) podem ser preenchidos.`);
    const reps: Replacement[] = Array.isArray(input.substituicoes) ? input.substituicoes : [];
    const { buffer, counts } = reps.length ? await fillDocx(a.buffer, reps) : { buffer: a.buffer, counts: [] as number[] };
    let fileName = String(input.nome_ficheiro || a.name).replace(/[\\/:*?"<>|]/g, '_');
    if (!/\.docx$/i.test(fileName)) fileName += '.docx';
    await prisma.claudeFile.create({ data: { requestId: id, name: fileName, contentType: DOCX, data: new Uint8Array(buffer) } });
    const applied = counts.filter((c) => c > 0).length;
    await addStep(id, steps, 'tool', reps.length ? `Ficheiro criado: ${fileName} (${applied} de ${reps.length} substituições aplicadas)` : `Ficheiro criado: ${fileName}`);
    return `Ficheiro "${fileName}" criado.${reps.length ? ` Ocorrências substituídas por item: ${reps.map((r, i) => `[${i + 1}] "${r.procurar.slice(0, 40)}" → ${counts[i]}`).join('; ')}` : ''}`;
  }
  if (name === 'enviar_email') {
    const clean = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean);
    const to = clean(input.para);
    const cc = clean(input.cc);
    if (to.length === 0) throw new Error('Falta o destinatário.');
    const bad = [...to, ...cc].find((x) => !ADDR.test(x));
    if (bad) throw new Error(`Endereço inválido: ${bad}`);
    const mode = input.modo === 'reencaminhar' ? 'forward' : input.modo === 'responder_todos' ? 'replyAll' : 'reply';
    const req = await prisma.claudeRequest.findUniqueOrThrow({ where: { id }, select: { emailId: true, outbox: true } });
    // Files by name, among everything created in this conversation (the newest wins)
    const all = await prisma.claudeFile.findMany({
      where: { request: { emailId: req.emailId } }, orderBy: { createdAt: 'desc' }, select: { id: true, name: true },
    });
    const files: { id: string; name: string }[] = [];
    for (const n of clean(input.anexar)) {
      const f = all.find((x) => x.name.toLowerCase() === n.toLowerCase());
      if (!f) throw new Error(`Não existe nenhum ficheiro criado com o nome "${n}". Ficheiros disponíveis: ${[...new Set(all.map((x) => x.name))].join(', ') || 'nenhum'}.`);
      files.push(f);
    }
    const own = new Set((await prisma.emailAccount.findMany({ select: { email: true } })).map((x) => x.email.toLowerCase()));
    const item: OutboxItem = { id: randomUUID(), mode, to, cc, subject: String(input.assunto || ''), body: String(input.corpo || ''), files, status: 'pending' };
    const mine = [...to, ...cc].every((x) => own.has(x.toLowerCase()));
    let result: string;
    if (mine) {
      await deliver(req.emailId, item);
      item.status = 'sent'; item.sentAt = new Date().toISOString();
      await addStep(id, steps, 'tool', `Email enviado para ${to.join(', ')}${files.length ? ` com ${files.map((f) => f.name).join(', ')}` : ''}`);
      result = `Enviado para ${[...to, ...cc].join(', ')}.`;
    } else {
      await addStep(id, steps, 'tool', `Email preparado para ${to.join(', ')}: à espera que carregues em Enviar`);
      result = 'NÃO enviado ainda: há destinatários que não são caixas do utilizador. O email ficou preparado na janela e só sai quando ele carregar em Enviar. Diz-lhe isso.';
    }
    await prisma.claudeRequest.update({ where: { id }, data: { outbox: [...((req.outbox as any[]) || []), item] as any } });
    return result;
  }
  throw new Error(`Ferramenta desconhecida: ${name}`);
}

const ADDR = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const escHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Sends one prepared email from the mailbox that holds the original, then re-syncs that mailbox. */
async function deliver(emailId: string, item: OutboxItem): Promise<void> {
  const email = await prisma.email.findUnique({ where: { id: emailId } });
  if (!email) throw new Error('O email original já não existe na aplicação.');
  const attachments = [];
  for (const f of item.files) {
    const row = await prisma.claudeFile.findUnique({ where: { id: f.id } });
    if (!row) throw new Error(`O ficheiro "${f.name}" já não existe.`);
    attachments.push({ name: row.name, contentType: row.contentType, buffer: Buffer.from(row.data) });
  }
  const html = escHtml(item.body).replace(/\r?\n/g, '<br>');
  await sendComposed(email.accountId, email.externalId, item.mode, { to: item.to, cc: item.cc, subject: item.subject, html, attachments });
  const accId = email.accountId;
  void (async () => {
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 4000));
      if (!(await prisma.syncJob.findFirst({ where: { status: 'running' }, select: { id: true } }))) break;
    }
    await startSyncJob([accId]);
  })().catch((e) => console.error('[claude] post-send sync failed:', e?.message));
}

/** The user clicked "Enviar" on an email Claude prepared for someone else. */
export async function sendOutboxItem(requestId: string, itemId: string): Promise<OutboxItem> {
  const req = await prisma.claudeRequest.findUnique({ where: { id: requestId }, select: { emailId: true, outbox: true } });
  const list = ((req?.outbox as any[]) || []) as OutboxItem[];
  const item = list.find((x) => x.id === itemId);
  if (!req || !item) throw new Error('Email preparado não encontrado.');
  if (item.status === 'sent') throw new Error('Este email já foi enviado.');
  try {
    await deliver(req.emailId, item);
    item.status = 'sent'; item.sentAt = new Date().toISOString(); delete item.error;
  } catch (e: any) {
    item.status = 'error'; item.error = e?.message || 'erro';
  }
  await prisma.claudeRequest.update({ where: { id: requestId }, data: { outbox: list as any } });
  if (item.status === 'error') throw new Error(`Não foi enviado: ${item.error}`);
  return item;
}

// The email as Claude sees it, kept for a while so follow-up questions do not fetch and convert it again
const emailCache = new Map<string, { at: number; atts: Att[]; first: any[] }>();
const CACHE_MS = 2 * 60 * 60 * 1000;

const lisbon = (d: Date) => d.toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Earlier turns go back without their thinking blocks (those are only valid inside the run that made them). */
function replay(transcript: any[]): any[] {
  return transcript.map((m) => {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) return m;
    const content = m.content.filter((b: any) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
    return { role: 'assistant', content: content.length ? content : [{ type: 'text', text: '(continua)' }] };
  });
}

/** Creates the request and runs it in the background; the client polls for steps and the answer. */
export async function startClaudeRequest(emailId: string, prompt: string): Promise<string> {
  const email = await prisma.email.findUnique({ where: { id: emailId }, select: { id: true, subject: true } });
  if (!email) throw new Error('Email não encontrado');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('A chave da API da Anthropic não está configurada (ANTHROPIC_API_KEY).');
  const row = await prisma.claudeRequest.create({ data: { emailId, emailSubject: email.subject, prompt, model: MODEL } });
  run(row.id).catch((e) => console.error('[claude] run failed:', e));
  return row.id;
}

async function run(id: string): Promise<void> {
  const steps: Step[] = [];
  let inTok = 0;
  let outTok = 0;
  try {
    const req = await prisma.claudeRequest.findUniqueOrThrow({ where: { id } });
    const email = await prisma.email.findUnique({ where: { id: req.emailId }, include: { account: true } });
    if (!email) throw new Error('O email já não existe na aplicação.');
    const provider = email.account.provider as string;

    for (const [k, v] of emailCache) if (Date.now() - v.at > CACHE_MS) emailCache.delete(k);
    let cached = emailCache.get(req.emailId);
    if (!cached) {
      await addStep(id, steps, 'info', 'A ler o email');
      const body = await loadBody(email, provider);
      const notes: string[] = [];
      let atts: Att[] = [];
      if (email.hasAttachments) {
        atts = await modernise(await loadAttachments(email, provider), notes);
        await addStep(id, steps, 'info', `Anexos lidos: ${atts.length ? atts.map((a) => (a.convertedFrom ? `${a.convertedFrom} (convertido para .docx)` : a.name)).join(', ') : 'nenhum'}`);
      }
      const first = await emailBlocks(email, atts, body, notes);
      for (const n of notes) await addStep(id, steps, 'error', n);
      cached = { at: Date.now(), atts, first };
      emailCache.set(req.emailId, cached);
    }
    const { atts, first } = cached;

    // Earlier requests about this same email are the conversation so far, tool calls included,
    // so a follow-up question does not repeat the work
    const earlier = await prisma.claudeRequest.findMany({
      where: { emailId: req.emailId, status: 'done', createdAt: { lt: req.createdAt } },
      orderBy: { createdAt: 'asc' }, select: { prompt: true, answer: true, transcript: true, createdAt: true },
    });
    const ask = (prompt: string, at: Date) => ({ type: 'text', text: `Pedido (feito em ${lisbon(at)}, hora de Lisboa): ${prompt}` });
    const messages: any[] = [];
    earlier.forEach((e, i) => {
      messages.push({ role: 'user', content: [...(i === 0 ? first : []), ask(e.prompt, e.createdAt)] });
      if (Array.isArray(e.transcript) && e.transcript.length) messages.push(...replay(e.transcript as any[]));
      else messages.push({ role: 'assistant', content: e.answer || '(sem resposta)' });
    });
    messages.push({ role: 'user', content: [...(earlier.length === 0 ? first : []), ask(req.prompt, req.createdAt)] });
    const mark = messages.length; // what this request adds starts here

    let answer = '';
    for (let turn = 0; ; turn++) {
      if (turn >= MAX_TURNS) throw new Error(`Parei ao fim de ${MAX_TURNS} passos sem chegar a uma resposta.`);
      const response: any = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 16000,
        system: systemPrompt(),
        tools: TOOLS,
        messages,
        output_config: { effort: 'high' },
        cache_control: { type: 'ephemeral' }, // the email and attachments are re-sent on every step
      } as any);
      inTok += (response.usage?.input_tokens || 0) + (response.usage?.cache_read_input_tokens || 0) + (response.usage?.cache_creation_input_tokens || 0);
      outTok += response.usage?.output_tokens || 0;

      const text = (response.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim();
      if (response.stop_reason === 'refusal') throw new Error('O Claude recusou este pedido.');
      if (response.stop_reason === 'max_tokens') throw new Error('A resposta foi cortada por ser demasiado longa. Pede uma parte de cada vez.');
      if (response.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: response.content }); continue; }
      if (response.stop_reason !== 'tool_use') { answer = text; messages.push({ role: 'assistant', content: response.content }); break; }

      messages.push({ role: 'assistant', content: response.content });
      if (text) await addStep(id, steps, 'info', text);
      const results: any[] = [];
      for (const b of response.content.filter((x: any) => x.type === 'tool_use')) {
        try {
          results.push({ type: 'tool_result', tool_use_id: b.id, content: await runTool(id, steps, atts, b.name, b.input || {}) });
        } catch (e: any) {
          const msg = e?.message || 'erro';
          await addStep(id, steps, 'error', `Falhou: ${msg}`);
          results.push({ type: 'tool_result', tool_use_id: b.id, content: `Erro: ${msg}`, is_error: true });
        }
      }
      messages.push({ role: 'user', content: results });
    }

    await prisma.claudeRequest.update({
      where: { id },
      data: {
        status: 'done', answer: answer || '(sem texto na resposta)', steps: steps as any,
        transcript: JSON.parse(JSON.stringify(messages.slice(mark))), inputTokens: inTok, outputTokens: outTok, finishedAt: new Date(),
      },
    });
  } catch (e: any) {
    const msg = e instanceof Anthropic.APIError ? `Erro da API do Claude (${e.status ?? 'rede'}): ${e.message}` : (e?.message || 'Erro');
    console.error('[claude]', id, msg);
    await prisma.claudeRequest.update({
      where: { id },
      data: { status: 'error', error: msg, steps: steps as any, inputTokens: inTok, outputTokens: outTok, finishedAt: new Date() },
    }).catch(() => {});
  }
}

/** A restart kills the requests that were running: say so instead of leaving them "a correr". */
export async function cleanupOrphanClaudeRequests(): Promise<void> {
  await prisma.claudeRequest.updateMany({
    where: { status: 'running' },
    data: { status: 'error', error: 'Interrompido por um reinício do servidor. Envia o pedido outra vez.', finishedAt: new Date() },
  });
}
