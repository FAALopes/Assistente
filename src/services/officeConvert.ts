import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

// Old Word files (.doc, .rtf, .odt) are converted to .docx with LibreOffice, which is installed in
// the server image (railpack.json). If it is missing, .doc files can still be read as plain text.

export const LEGACY_WORD = /\.(doc|rtf|odt|dot|wps)$/i;

function run(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += String(d); });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('a conversão demorou demasiado')); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('exit', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(err.trim().slice(0, 300) || `código ${code}`)); });
  });
}

/** Converts a legacy Word file to .docx. Throws when LibreOffice is not available or fails. */
export async function convertToDocx(buffer: Buffer, name: string): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'conv-'));
  try {
    const ext = (name.match(/\.[a-z0-9]+$/i) || ['.doc'])[0].toLowerCase();
    const src = path.join(dir, `in${ext}`);
    await fs.writeFile(src, buffer);
    const profile = `file://${path.join(dir, 'profile').split(path.sep).join('/')}`;
    let lastErr: any = null;
    for (const bin of ['soffice', 'libreoffice']) {
      try {
        await run(bin, [`-env:UserInstallation=${profile}`, '--headless', '--norestore', '--convert-to', 'docx:MS Word 2007 XML', '--outdir', dir, src], 90000);
        return await fs.readFile(path.join(dir, 'in.docx'));
      } catch (e) { lastErr = e; }
    }
    throw new Error(`LibreOffice indisponível ou falhou: ${lastErr?.message || 'erro'}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Plain text of an old .doc (no layout), for when the conversion is not possible. */
export async function legacyDocText(buffer: Buffer): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const WordExtractor = require('word-extractor');
  const doc = await new WordExtractor().extract(buffer);
  return [doc.getHeaders?.() || '', doc.getBody() || '', doc.getFootnotes?.() || ''].filter((s: string) => s && s.trim()).join('\n');
}
