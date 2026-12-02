import Anthropic from '@anthropic-ai/sdk';
import { prisma } from '../index';
import { getRawMime } from './mailService';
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

interface Att { name: string; contentType: string; buffer: Buffer }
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

const kind = (a: Att): 'pdf' | 'image' | 'docx' | 'text' | 'other' => {
  const n = a.name.toLowerCase();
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
        blocks.push({ type: 'text', text: `${label} (Word) — texto do documento:\n<anexo>\n${await docxToText(a.buffer)}\n</anexo>` });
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
- Preencher um modelo Word (.docx) que venha em anexo, com a ferramenta preencher_docx; o ficheiro preenchido fica disponível para ele descarregar.

O que não podes fazer: enviar, mover ou apagar emails, nem alterar dados em nenhuma aplicação. Se o pedido exigir isso, faz o que for possível (por exemplo, redigir o texto da resposta) e diz claramente o que fica por fazer à mão.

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
    if (reps.length === 0) throw new Error('Sem substituições.');
    const { buffer, counts } = await fillDocx(a.buffer, reps);
    let fileName = String(input.nome_ficheiro || a.name).replace(/[\\/:*?"<>|]/g, '_');
    if (!/\.docx$/i.test(fileName)) fileName += '.docx';
    await prisma.claudeFile.create({ data: { requestId: id, name: fileName, contentType: DOCX, data: new Uint8Array(buffer) } });
    const applied = counts.filter((c) => c > 0).length;
    await addStep(id, steps, 'tool', `Ficheiro criado: ${fileName} (${applied} de ${reps.length} substituições aplicadas)`);
    return `Ficheiro "${fileName}" criado. Ocorrências substituídas por item: ${reps.map((r, i) => `[${i + 1}] "${r.procurar.slice(0, 40)}" → ${counts[i]}`).join('; ')}`;
  }
  throw new Error(`Ferramenta desconhecida: ${name}`);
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

    await addStep(id, steps, 'info', 'A ler o email');
    const body = await loadBody(email, provider);
    let atts: Att[] = [];
    if (email.hasAttachments) {
      atts = await loadAttachments(email, provider);
      await addStep(id, steps, 'info', `Anexos lidos: ${atts.length ? atts.map((a) => a.name).join(', ') : 'nenhum'}`);
    }
    const notes: string[] = [];
    const first = await emailBlocks(email, atts, body, notes);
    for (const n of notes) await addStep(id, steps, 'error', n);

    // Earlier requests about this same email are the conversation so far
    const earlier = await prisma.claudeRequest.findMany({
      where: { emailId: req.emailId, status: 'done', createdAt: { lt: req.createdAt } },
      orderBy: { createdAt: 'asc' }, select: { prompt: true, answer: true },
    });
    const messages: any[] = [];
    const turns = [...earlier.map((e) => ({ prompt: e.prompt, answer: e.answer || '' })), { prompt: req.prompt, answer: null as string | null }];
    turns.forEach((t, i) => {
      const content: any[] = i === 0 ? [...first] : [];
      content.push({ type: 'text', text: `Pedido: ${t.prompt}` });
      messages.push({ role: 'user', content });
      if (t.answer !== null) messages.push({ role: 'assistant', content: t.answer || '(sem resposta)' });
    });

    await addStep(id, steps, 'info', 'A pensar');
    let answer = '';
    for (let turn = 0; ; turn++) {
      if (turn >= MAX_TURNS) throw new Error(`Parei ao fim de ${MAX_TURNS} passos sem chegar a uma resposta.`);
      const response: any = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 16000,
        system: systemPrompt(),
        tools: TOOLS,
        messages,
        cache_control: { type: 'ephemeral' }, // the email and attachments are re-sent on every step
      } as any);
      inTok += (response.usage?.input_tokens || 0) + (response.usage?.cache_read_input_tokens || 0) + (response.usage?.cache_creation_input_tokens || 0);
      outTok += response.usage?.output_tokens || 0;

      const text = (response.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim();
      if (response.stop_reason === 'refusal') throw new Error('O Claude recusou este pedido.');
      if (response.stop_reason === 'max_tokens') throw new Error('A resposta foi cortada por ser demasiado longa. Pede uma parte de cada vez.');
      if (response.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: response.content }); continue; }
      if (response.stop_reason !== 'tool_use') { answer = text; break; }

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
      data: { status: 'done', answer: answer || '(sem texto na resposta)', steps: steps as any, inputTokens: inTok, outputTokens: outTok, finishedAt: new Date() },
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
