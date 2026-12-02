import JSZip from 'jszip';

// Reading and filling Word (.docx) files for "Enviar para Claude".

export async function docxToText(buffer: Buffer): Promise<string> {
  const mammoth = await import('mammoth');
  const r = await mammoth.extractRawText({ buffer });
  return r.value || '';
}

export interface Replacement { procurar: string; substituir: string; todas?: boolean }

const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const RUN_TEXT = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>/g;
const textNode = (t: string) => `<w:t xml:space="preserve">${esc(t)}</w:t>`;

/**
 * Replaces text inside the paragraphs of a .docx, keeping the document's layout.
 * When the text sits inside one run its formatting is kept; when Word split it across runs,
 * the paragraph's text is merged into its first run (paragraph style kept, mixed bold/italic lost).
 * Returns how many times each replacement was applied.
 */
export async function fillDocx(buffer: Buffer, reps: Replacement[]): Promise<{ buffer: Buffer; counts: number[] }> {
  const zip = await JSZip.loadAsync(buffer);
  const counts = reps.map(() => 0);
  const parts = Object.keys(zip.files).filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n));

  for (const name of parts) {
    let xml = await zip.file(name)!.async('string');
    xml = xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (para) => {
      const texts: string[] = [];
      para.replace(RUN_TEXT, (_m, t) => { texts.push(unesc(t || '')); return _m; });
      if (texts.length === 0) return para;
      let changed = false;

      reps.forEach((r, i) => {
        if (!r.procurar || (!r.todas && counts[i] > 0)) return;
        // 1) inside a single run: formatting kept
        let hit = false;
        for (let k = 0; k < texts.length; k++) {
          if (!texts[k].includes(r.procurar)) continue;
          if (r.todas) {
            counts[i] += texts[k].split(r.procurar).length - 1;
            texts[k] = texts[k].split(r.procurar).join(r.substituir);
          } else {
            texts[k] = texts[k].replace(r.procurar, () => r.substituir);
            counts[i] += 1;
          }
          hit = true; changed = true;
          if (!r.todas) break;
        }
        // 2) split across runs: work on the paragraph's whole text
        if (!hit && texts.join('').includes(r.procurar)) {
          const joined = texts.join('');
          const out = r.todas ? joined.split(r.procurar).join(r.substituir) : joined.replace(r.procurar, () => r.substituir);
          counts[i] += r.todas ? joined.split(r.procurar).length - 1 : 1;
          texts[0] = out;
          for (let k = 1; k < texts.length; k++) texts[k] = '';
          changed = true;
        }
      });

      if (!changed) return para;
      let k = 0;
      return para.replace(RUN_TEXT, () => textNode(texts[k++] ?? ''));
    });
    zip.file(name, xml);
  }
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), counts };
}
