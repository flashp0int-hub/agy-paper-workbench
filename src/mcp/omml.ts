/**
 * Pure-JS LaTeX -> MathML (`temml`) -> Word OMML (`m:oMath`) converter with
 * safe `$...$` text fallback so `.docx` exports never fail on rare LaTeX macros.
 */

import temml from 'temml';
import { mml2omml } from 'mathml2omml';
import { ImportedXmlComponent } from 'docx';

export interface OmmlConversionResult {
  ok: boolean;
  ommlXml?: string;
  mathml?: string;
  fallbackText: string;
  error?: string;
}

const MATH_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function normalizeOmmlXml(rawXml: string): string {
  let xml = rawXml.trim().replace(/^<\?xml[^?]*\?>\s*/i, '');
  if (!xml.includes('<m:oMath')) {
    return '';
  }

  xml = xml.replace(/^<(m:oMath(?:Para)?)([^>]*)>/, (_match, tag: string, attrs: string) => {
    let nextAttrs = attrs;
    if (!/xmlns:m=/.test(nextAttrs)) nextAttrs += ` xmlns:m="${MATH_NS}"`;
    if (!/xmlns:w=/.test(nextAttrs)) nextAttrs += ` xmlns:w="${WORD_NS}"`;
    return `<${tag}${nextAttrs}>`;
  });

  return xml;
}

export function latexToOmml(latex: string, displayMode = false): OmmlConversionResult {
  const cleaned = latex.trim();
  const fallbackText = displayMode ? `$$${cleaned}$$` : `$${cleaned}$`;
  if (!cleaned) {
    return { ok: false, fallbackText, error: '空公式' };
  }

  try {
    const mathml = temml.renderToString(cleaned, {
      displayMode,
      xml: true,
      throwOnError: true,
    });
    if (!mathml || !mathml.includes('<math')) {
      return { ok: false, fallbackText, error: 'MathML 转换结果为空' };
    }

    const rawOmml = mml2omml(mathml);
    const ommlXml = normalizeOmmlXml(rawOmml);
    if (!ommlXml) {
      return { ok: false, mathml, fallbackText, error: 'OMML 输出缺少 m:oMath 节点' };
    }

    return {
      ok: true,
      ommlXml,
      mathml,
      fallbackText,
    };
  } catch (err) {
    return {
      ok: false,
      fallbackText,
      error: err instanceof Error ? err.message : 'LaTeX 转 OMML 失败',
    };
  }
}

/**
 * Convert an `<m:oMath>...</m:oMath>` XML string into a `docx` component
 * usable directly inside `Paragraph.children`.
 */
export function createOmmlParagraphChild(ommlXml: string): ImportedXmlComponent | null {
  try {
    const wrapped = ImportedXmlComponent.fromXmlString(ommlXml);
    const rootList = (wrapped as unknown as { root?: unknown[] }).root;
    if (Array.isArray(rootList) && rootList.length > 0) {
      const first = rootList[0];
      if (first && typeof first === 'object') {
        return first as ImportedXmlComponent;
      }
    }
    return wrapped;
  } catch {
    return null;
  }
}
