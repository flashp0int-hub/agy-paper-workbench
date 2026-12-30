import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Verified raw schema of Antigravity `transcript.jsonl` / `transcript_full.jsonl`.
 * Note: `thinking` is NEVER exposed outside this module.
 */
interface RawTranscriptEntry {
  step_index?: unknown;
  source?: unknown;
  type?: unknown;
  status?: unknown;
  created_at?: unknown;
  model?: unknown;
  content?: unknown;
  thinking?: unknown;
  tool_calls?: unknown;
  truncated_fields?: unknown;
  error?: unknown;
}

export interface TranscriptFinalResponse {
  stepIndex: number;
  content: string;
  model?: string;
  createdAt?: string;
  resolvedFromFull: boolean;
}

export interface TranscriptProgressSnapshot {
  maxStepIndex: number;
  hasNewSteps: boolean;
  hasRunningStep: boolean;
  hasDoneStepAfterBaseline: boolean;
  errorMessage?: string;
}

export interface ExtractFinalResponseOptions {
  /**
   * When `content` is marked in `truncated_fields` and the matching step is not
   * yet present in `transcript_full.jsonl`, return `null` by default so polling
   * waits for the full file flush instead of delivering truncated output.
   */
  allowTruncatedFallback?: boolean;
}

export interface TranscriptReaderOptions {
  brainDir?: string;
}

const VALID_CONVERSATION_ID_RE = /^[A-Za-z0-9._-]+$/;

export function resolveDefaultBrainDir(env: NodeJS.ProcessEnv = process.env): string {
  const appDataDir = env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (appDataDir) {
    return path.join(appDataDir, 'brain');
  }
  const homeDir =
    process.platform === 'win32' ? env.USERPROFILE || os.homedir() : os.homedir();
  return path.join(homeDir, '.gemini', 'antigravity', 'brain');
}

function assertValidConversationId(conversationId: string): void {
  if (
    !conversationId ||
    conversationId === '.' ||
    conversationId === '..' ||
    conversationId.includes('..') ||
    !VALID_CONVERSATION_ID_RE.test(conversationId)
  ) {
    throw new Error(`Invalid conversationId for transcript path: ${conversationId}`);
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isContentTruncated(entry: RawTranscriptEntry): boolean {
  return (
    Array.isArray(entry.truncated_fields) &&
    entry.truncated_fields.some((field) => field === 'content')
  );
}

function hasToolCalls(entry: RawTranscriptEntry): boolean {
  return Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
}

async function readJsonlEntries(filePath: string): Promise<RawTranscriptEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return [];
    throw err;
  }

  const entries: RawTranscriptEntry[] = [];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        entries.push(parsed as RawTranscriptEntry);
      }
    } catch {
      // Ignore a partially flushed line while the transcript writer is appending.
    }
  }
  return entries;
}

/**
 * Reads Antigravity conversation transcripts strictly isolating `content` and
 * stripping `thinking` at the boundary. Always consults `transcript_full.jsonl`
 * whenever `truncated_fields` includes `"content"`.
 */
export class TranscriptReader {
  private readonly brainDir: string;

  constructor(options: TranscriptReaderOptions = {}) {
    this.brainDir = options.brainDir ?? resolveDefaultBrainDir();
  }

  getTranscriptPaths(conversationId: string): {
    transcriptPath: string;
    transcriptFullPath: string;
  } {
    assertValidConversationId(conversationId);
    const logsDir = path.join(this.brainDir, conversationId, '.system_generated', 'logs');
    return {
      transcriptPath: path.join(logsDir, 'transcript.jsonl'),
      transcriptFullPath: path.join(logsDir, 'transcript_full.jsonl'),
    };
  }

  async getBaselineStepIndex(conversationId: string): Promise<number> {
    const { transcriptPath } = this.getTranscriptPaths(conversationId);
    const entries = await readJsonlEntries(transcriptPath);
    let maxStep = -1;
    for (const entry of entries) {
      if (typeof entry.step_index === 'number' && Number.isFinite(entry.step_index)) {
        if (entry.step_index > maxStep) {
          maxStep = entry.step_index;
        }
      }
    }
    return maxStep;
  }

  async inspectProgress(
    conversationId: string,
    baselineStepIndex: number,
  ): Promise<TranscriptProgressSnapshot> {
    const { transcriptPath } = this.getTranscriptPaths(conversationId);
    const entries = await readJsonlEntries(transcriptPath);

    let maxStepIndex = -1;
    let hasNewSteps = false;
    let hasRunningStep = false;
    let hasDoneStepAfterBaseline = false;
    let errorMessage: string | undefined;

    for (const entry of entries) {
      const stepIndex =
        typeof entry.step_index === 'number' && Number.isFinite(entry.step_index)
          ? entry.step_index
          : -1;
      if (stepIndex > maxStepIndex) {
        maxStepIndex = stepIndex;
      }
      if (stepIndex <= baselineStepIndex) continue;

      hasNewSteps = true;
      const status = typeof entry.status === 'string' ? entry.status : '';
      const type = typeof entry.type === 'string' ? entry.type : '';

      if (status === 'RUNNING' || status === 'PENDING' || status === 'IN_PROGRESS') {
        hasRunningStep = true;
      }
      if (status === 'DONE') {
        hasDoneStepAfterBaseline = true;
      }

      if (status === 'ERROR' || type === 'ERROR_MESSAGE') {
        if (isNonEmptyString(entry.error)) {
          errorMessage = entry.error;
        } else if (isNonEmptyString(entry.content)) {
          errorMessage = entry.content;
        } else {
          errorMessage = `Conversation step ${stepIndex} reported an error`;
        }
      }
    }

    return {
      maxStepIndex,
      hasNewSteps,
      hasRunningStep,
      hasDoneStepAfterBaseline,
      errorMessage,
    };
  }

  /**
   * Extracts the latest final assistant response with:
   *   `step_index > baselineStepIndex`
   *   `&& type === "PLANNER_RESPONSE"`
   *   `&& status === "DONE"`
   *   `&& (!tool_calls || tool_calls.length === 0)`
   *   `&& content`
   *
   * Strictly omits `thinking` and any other non-whitelisted transcript fields.
   */
  async extractFinalResponse(
    conversationId: string,
    baselineStepIndex: number,
    options: ExtractFinalResponseOptions = {},
  ): Promise<TranscriptFinalResponse | null> {
    const { transcriptPath, transcriptFullPath } = this.getTranscriptPaths(conversationId);
    const entries = await readJsonlEntries(transcriptPath);

    let candidate: RawTranscriptEntry | null = null;
    let candidateStepIndex = -1;

    for (const entry of entries) {
      if (typeof entry.step_index !== 'number' || !Number.isFinite(entry.step_index)) {
        continue;
      }
      if (entry.step_index <= baselineStepIndex) continue;
      if (entry.type !== 'PLANNER_RESPONSE') continue;
      if (entry.status !== 'DONE') continue;
      if (hasToolCalls(entry)) continue;

      const truncated = isContentTruncated(entry);
      if (!truncated && !isNonEmptyString(entry.content)) continue;

      if (entry.step_index >= candidateStepIndex) {
        candidate = entry;
        candidateStepIndex = entry.step_index;
      }
    }

    if (!candidate) return null;

    const modelBase = isNonEmptyString(candidate.model) ? candidate.model : undefined;
    const createdAtBase = isNonEmptyString(candidate.created_at) ? candidate.created_at : undefined;

    if (isContentTruncated(candidate)) {
      const fullEntries = await readJsonlEntries(transcriptFullPath);
      const matchingFull = fullEntries.find(
        (item) => item.step_index === candidateStepIndex && isNonEmptyString(item.content),
      );

      if (matchingFull && isNonEmptyString(matchingFull.content)) {
        const result: TranscriptFinalResponse = {
          stepIndex: candidateStepIndex,
          content: matchingFull.content,
          resolvedFromFull: true,
        };
        const fullModel = isNonEmptyString(matchingFull.model) ? matchingFull.model : modelBase;
        const fullCreatedAt = isNonEmptyString(matchingFull.created_at)
          ? matchingFull.created_at
          : createdAtBase;
        if (fullModel) result.model = fullModel;
        if (fullCreatedAt) result.createdAt = fullCreatedAt;
        return result;
      }

      if (!options.allowTruncatedFallback || !isNonEmptyString(candidate.content)) {
        return null;
      }
    }

    if (!isNonEmptyString(candidate.content)) {
      return null;
    }

    const result: TranscriptFinalResponse = {
      stepIndex: candidateStepIndex,
      content: candidate.content,
      resolvedFromFull: false,
    };
    if (modelBase) result.model = modelBase;
    if (createdAtBase) result.createdAt = createdAtBase;
    return result;
  }
}
