import { diffChars, diffWords } from 'diff';

export interface DiffSpan {
  value: string;
  added?: boolean;
  removed?: boolean;
}

/**
 * Chinese-aware diff: uses character-level diff when Chinese characters dominate
 * (for surgical red/green word-level feedback), or word-level diff for English.
 */
export function computeAcademicDiff(original: string, revised: string): DiffSpan[] {
  const cjkCount = (original + revised).match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const totalLen = Math.max(1, (original + revised).length);
  if (cjkCount / totalLen > 0.15) {
    return diffChars(original, revised).map((part) => ({
      value: part.value,
      added: part.added,
      removed: part.removed,
    }));
  }
  return diffWords(original, revised).map((part) => ({
    value: part.value,
    added: part.added,
    removed: part.removed,
  }));
}
