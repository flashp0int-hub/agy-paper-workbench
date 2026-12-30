import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TranscriptReader } from '../../src/sidecar/transcript-reader';

const tempDirs: string[] = [];

async function makeTempBrain(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-brain-'));
  tempDirs.push(dir);
  return dir;
}

async function writeTranscriptFiles(
  brainDir: string,
  convId: string,
  compactLines: unknown[],
  fullLines?: unknown[],
): Promise<void> {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  await fs.mkdir(logsDir, { recursive: true });
  await fs.writeFile(
    path.join(logsDir, 'transcript.jsonl'),
    compactLines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n'),
    'utf8',
  );
  if (fullLines) {
    await fs.writeFile(
      path.join(logsDir, 'transcript_full.jsonl'),
      fullLines.map((line) => JSON.stringify(line)).join('\n'),
      'utf8',
    );
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('TranscriptReader', () => {
  it('returns -1 baseline for non-existent transcripts and max step_index when present', async () => {
    const brainDir = await makeTempBrain();
    const reader = new TranscriptReader({ brainDir });

    expect(await reader.getBaselineStepIndex('conv-missing')).toBe(-1);

    await writeTranscriptFiles(brainDir, 'conv-1', [
      { step_index: 0, type: 'USER_INPUT', status: 'DONE', content: 'hi' },
      { step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'hello' },
      '{"step_index": 4, "type": "PLANNER_RESPONSE", "unterminated',
    ]);
    expect(await reader.getBaselineStepIndex('conv-1')).toBe(3);
  });

  it('strictly strips thinking and filters intermediate/tool-call/baseline steps', async () => {
    const brainDir = await makeTempBrain();
    const reader = new TranscriptReader({ brainDir });

    await writeTranscriptFiles(brainDir, 'conv-strip', [
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'old-model',
        thinking: 'OLD_SECRET_THOUGHT',
        content: 'Old response before baseline',
      },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-xhigh',
        thinking: 'TOOL_SECRET_THOUGHT',
        tool_calls: [{ name: 'read_file', args: {} }],
        content: 'Calling a tool...',
      },
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        status: 'RUNNING',
        model: 'gemini-4-neon-xhigh',
        thinking: 'RUNNING_SECRET_THOUGHT',
        content: 'Partial answer',
      },
      {
        step_index: 4,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-neon-xhigh',
        thinking: 'SUPER_SECRET_THINKING_DO_NOT_LEAK',
        tool_calls: [],
        created_at: '2026-12-29T12:00:00Z',
        content: '最终学术润色结果。',
      },
    ]);

    const result = await reader.extractFinalResponse('conv-strip', 1);
    expect(result).toEqual({
      stepIndex: 4,
      content: '最终学术润色结果。',
      model: 'gemini-4-neon-xhigh',
      createdAt: '2026-12-29T12:00:00Z',
      resolvedFromFull: false,
    });
    expect('thinking' in (result as object)).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SUPER_SECRET_THINKING');
  });

  it('reads matching step_index from transcript_full.jsonl when truncated_fields includes content', async () => {
    const brainDir = await makeTempBrain();
    const reader = new TranscriptReader({ brainDir });
    const fullContent = '完整长篇论文输出：' + '严密论证'.repeat(200);

    await writeTranscriptFiles(brainDir, 'conv-trunc', [
      {
        step_index: 5,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        model: 'gemini-4-carbon-high',
        thinking: 'SECRET_COMPACT_THOUGHT',
        content: '完整长篇论文输出：<truncated 1200 bytes>',
        truncated_fields: ['content'],
      },
    ]);

    // Before transcript_full.jsonl flushes, wait (return null) by default.
    expect(await reader.extractFinalResponse('conv-trunc', 2)).toBeNull();

    // Once transcript_full.jsonl has the matching step_index, return full content without thinking.
    await writeTranscriptFiles(
      brainDir,
      'conv-trunc',
      [
        {
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-carbon-high',
          thinking: 'SECRET_COMPACT_THOUGHT',
          content: '完整长篇论文输出：<truncated 1200 bytes>',
          truncated_fields: ['content'],
        },
      ],
      [
        {
          step_index: 4,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'Wrong step',
        },
        {
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          model: 'gemini-4-carbon-high',
          thinking: 'SECRET_FULL_THOUGHT_MUST_STRIP',
          content: fullContent,
        },
      ],
    );

    const result = await reader.extractFinalResponse('conv-trunc', 2);
    expect(result).toEqual({
      stepIndex: 5,
      content: fullContent,
      model: 'gemini-4-carbon-high',
      resolvedFromFull: true,
    });
    expect('thinking' in (result as object)).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SECRET_FULL_THOUGHT');
  });

  it('rejects path traversal in conversationId', async () => {
    const brainDir = await makeTempBrain();
    const reader = new TranscriptReader({ brainDir });
    await expect(reader.getBaselineStepIndex('../escape')).rejects.toThrow(/Invalid conversationId/);
    await expect(reader.getBaselineStepIndex('a/b')).rejects.toThrow(/Invalid conversationId/);
  });
});
