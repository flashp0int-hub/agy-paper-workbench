import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chunkPageText, extractPdfChunks } from '../../src/mcp/pdf-extractor';

const tempDirs: string[] = [];

function makeMinimalPdfBuffer(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    `5 0 obj << /Length ${Buffer.byteLength(stream, 'ascii')} >> stream\n${stream}\nendstream endobj`,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('pdf-extractor', () => {
  it('chunks long Chinese academic pages into overlapping 250-450 char sentence-snapped windows', () => {
    const sentence = '数字化转型通过优化企业内部资源配置效率显著促进绿色技术专利产出水平提升。';
    const pageText = sentence.repeat(24);
    const chunks = chunkPageText(3, pageText, 'ITEM1', 'ATT1');

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]!.pageNumber).toBe(3);
    expect(chunks[0]!.pageLabel).toBe('p.3');
    expect(chunks[0]!.charOffset).toBe(0);
    expect(chunks[0]!.text.length).toBeGreaterThanOrEqual(250);
    expect(chunks[0]!.text.length).toBeLessThanOrEqual(450);
    expect(chunks[0]!.text.endsWith('。')).toBe(true);
    // Overlapping window preserves boundary continuity.
    const tail = chunks[0]!.text.slice(-30);
    expect(chunks[1]!.text.includes(tail)).toBe(true);
  });

  it('extracts text page-by-page from a real PDF using pdfjs-dist legacy Node build', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-pdf-test-'));
    tempDirs.push(dir);
    const pdfPath = path.join(dir, 'sample.pdf');
    fs.writeFileSync(pdfPath, makeMinimalPdfBuffer('Green innovation and digital finance 2024.'));

    const chunks = await extractPdfChunks(pdfPath, 'ITEM_PDF', 'ATT_PDF', {
      pluginRoot: process.cwd(),
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.pageNumber).toBe(1);
    expect(chunks[0]!.text).toContain('Green innovation');
    expect(chunks[0]!.text).toContain('digital finance');
  });
});
