import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentApiRunner } from '../../src/sidecar/agentapi-runner';
import { SessionManager } from '../../src/sidecar/session-manager';
import { TranscriptReader } from '../../src/sidecar/transcript-reader';

const tempDirs: string[] = [];

async function makeTempBrain(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-session-brain-'));
  tempDirs.push(dir);
  return dir;
}

async function appendTranscript(brainDir: string, convId: string, entry: Record<string, unknown>) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  await fs.mkdir(logsDir, { recursive: true });
  const filePath = path.join(logsDir, 'transcript.jsonl');
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

async function waitFor<T>(
  check: () => T | Promise<T>,
  predicate: (val: T) => boolean,
  timeoutMs = 2000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await check();
    if (predicate(val)) return val;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function createMockRunner(overrides: Partial<AgentApiRunner> = {}): AgentApiRunner & {
  calls: Array<{ method: string; args: unknown }>;
} {
  const calls: Array<{ method: string; args: unknown }> = [];
  return {
    calls,
    isAvailable: () => true,
    getExecutablePath: () => 'mock-agentapi',
    newConversation: async (params) => {
      calls.push({ method: 'newConversation', args: params });
      return { conversationId: 'conv-perm-1', rawOutput: '{"conversationId":"conv-perm-1"}' };
    },
    sendMessage: async (params) => {
      calls.push({ method: 'sendMessage', args: params });
      return { rawOutput: '{"ok":true}' };
    },
    compact: async (conversationId) => {
      calls.push({ method: 'compact', args: { conversationId } });
      return { rawOutput: '{"ok":true}' };
    },
    getConversationMetadata: async (conversationId) => {
      calls.push({ method: 'getConversationMetadata', args: { conversationId } });
      return { id: conversationId };
    },
    ...overrides,
  };
}

describe('SessionManager', () => {
  it('auto-creates a permanent session, reuses it across turns, switches models, and strips thinking', async () => {
    const brainDir = await makeTempBrain();
    const runner = createMockRunner();
    const runStates = new Map<string, string>();
    const fetchCalls: Array<{ url: string; headers: Headers; body: string }> = [];

    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = String(init?.body ?? '');
      fetchCalls.push({ url, headers, body });
      const parsed = JSON.parse(body) as { conversationId: string };
      const runState = runStates.get(parsed.conversationId) ?? 'RUN_STATE_RUNNING';
      return new Response(JSON.stringify({ state: { runState } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const manager = new SessionManager({
      runner,
      transcriptReader: new TranscriptReader({ brainDir }),
      fetchFn,
      lsAddress: '127.0.0.1:59999',
      csrfToken: 'secret-csrf-token',
      pollIntervalMs: 15,
      idleGraceMs: 20,
      fullFlushGraceMs: 100,
    });

    // Turn 1: no conversationId -> auto-create
    const job1 = manager.enqueueAsk({
      conversationId: null,
      title: '[论文工作台] 碳中和',
      model: 'gemini-4-neon-xhigh',
      prompt: '第一轮提问',
    });

    await waitFor(
      () => runner.calls.length,
      (len) => len >= 1,
    );
    runStates.set('conv-perm-1', 'RUN_STATE_IDLE');
    await appendTranscript(brainDir, 'conv-perm-1', {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      model: 'gemini-4-neon-xhigh',
      thinking: 'HIDDEN_TURN_1_THINKING',
      content: '第一轮正式回答',
    });

    const res1 = await waitFor(
      () => manager.getJob(job1.jobId),
      (j) => j?.status === 'done',
    );
    expect(res1?.conversationId).toBe('conv-perm-1');
    expect(res1?.content).toBe('第一轮正式回答');
    expect(res1?.modelUsed).toBe('gemini-4-neon-xhigh');
    expect(res1?.stepIndex).toBe(1);
    expect(JSON.stringify(res1)).not.toContain('HIDDEN_TURN_1_THINKING');

    // Verify exact ConversationService RPC contract
    expect(fetchCalls.length).toBeGreaterThan(0);
    expect(fetchCalls[0].url).toBe(
      'http://127.0.0.1:59999/product.v1.ConversationService/GetConversation',
    );
    expect(fetchCalls[0].headers.get('Connect-Protocol-Version')).toBe('1');
    expect(fetchCalls[0].headers.get('x-antigravity-csrf-token')).toBe('secret-csrf-token');
    expect(JSON.parse(fetchCalls[0].body)).toEqual({ conversationId: 'conv-perm-1' });

    // Turn 2: reuse permanent session + switch model
    runStates.set('conv-perm-1', 'RUN_STATE_RUNNING');
    const job2 = manager.enqueueAsk({
      conversationId: 'conv-perm-1',
      model: 'gemini-4-carbon-high',
      prompt: '第二轮换模型提问',
    });

    await waitFor(
      () => runner.calls.length,
      (len) => len >= 2,
    );
    await appendTranscript(brainDir, 'conv-perm-1', {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      model: 'gemini-4-carbon-high',
      thinking: 'HIDDEN_TURN_2_THINKING',
      content: '第二轮正式回答',
    });
    runStates.set('conv-perm-1', 'RUN_STATE_IDLE');

    const res2 = await waitFor(
      () => manager.getJob(job2.jobId),
      (j) => j?.status === 'done',
    );
    expect(res2?.conversationId).toBe('conv-perm-1');
    expect(res2?.content).toBe('第二轮正式回答');
    expect(res2?.modelUsed).toBe('gemini-4-carbon-high');
    expect(res2?.stepIndex).toBe(3);

    // Only 1 newConversation ever called (permanent session reused).
    expect(runner.calls.filter((c) => c.method === 'newConversation')).toHaveLength(1);
    expect(runner.calls.filter((c) => c.method === 'sendMessage')).toEqual([
      {
        method: 'sendMessage',
        args: {
          conversationId: 'conv-perm-1',
          asUser: true,
          model: 'gemini-4-carbon-high',
          content: '第二轮换模型提问',
        },
      },
    ]);

    await manager.shutdown();
  });

  it('falls back to transcript.jsonl polling when ConversationService fails', async () => {
    const brainDir = await makeTempBrain();
    const runner = createMockRunner();
    const fetchFn = vi.fn(async () => new Response('boom', { status: 503 })) as unknown as typeof fetch;

    const manager = new SessionManager({
      runner,
      transcriptReader: new TranscriptReader({ brainDir }),
      fetchFn,
      lsAddress: '127.0.0.1:59999',
      csrfToken: 'tok',
      pollIntervalMs: 15,
    });

    const job = manager.enqueueAsk({
      conversationId: 'conv-fallback',
      model: 'pro',
      prompt: 'fallback test',
    });

    await waitFor(
      () => runner.calls.length,
      (len) => len === 1,
    );
    await appendTranscript(brainDir, 'conv-fallback', {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      model: 'gemini-helium-xhigh',
      thinking: 'MUST_NOT_LEAK',
      content: '兜底通道提取成功',
    });

    const done = await waitFor(
      () => manager.getJob(job.jobId),
      (j) => j?.status === 'done',
    );
    expect(done?.content).toBe('兜底通道提取成功');
    expect(JSON.stringify(done)).not.toContain('MUST_NOT_LEAK');

    await manager.shutdown();
  });

  it('soft-cancels in-flight turn, marks queued successor draining_previous, and prevents step_index cross-contamination', async () => {
    const brainDir = await makeTempBrain();
    await appendTranscript(brainDir, 'conv-iso', {
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: '历史轮次内容',
    });

    const runner = createMockRunner();
    let runState = 'RUN_STATE_RUNNING';
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ state: { runState } }), { status: 200 }),
    ) as unknown as typeof fetch;

    const manager = new SessionManager({
      runner,
      transcriptReader: new TranscriptReader({ brainDir }),
      fetchFn,
      lsAddress: '127.0.0.1:59999',
      csrfToken: 'tok',
      pollIntervalMs: 15,
      idleGraceMs: 20,
    });

    // Job 1 starts immediately and stays RUNNING.
    const job1 = manager.enqueueAsk({
      conversationId: 'conv-iso',
      model: 'gemini-4-neon-xhigh',
      prompt: '会被取消的第一轮',
    });
    await waitFor(
      () => runner.calls.length,
      (len) => len === 1,
    );

    // User clicks Cancel on Job 1 -> immediate soft-cancel while mutex stays locked.
    const cancelRes = manager.cancelJob(job1.jobId);
    expect(cancelRes).toEqual({
      jobId: job1.jobId,
      status: 'cancelled',
      draining: true,
    });

    // User submits Job 2 BEFORE Job 1 finishes draining -> MUST report draining_previous and wait.
    const job2 = manager.enqueueAsk({
      conversationId: 'conv-iso',
      model: 'gemini-4-hydrogen-high',
      prompt: '全新的第二轮',
    });
    expect(job2.status).toBe('draining_previous');
    expect(job2.queueNote).toBeTruthy();
    expect(manager.getJob(job2.jobId)?.status).toBe('draining_previous');

    // Verify Job 2 has NOT been sent yet!
    await new Promise((r) => setTimeout(r, 40));
    expect(runner.calls).toHaveLength(1);

    // Now background Turn 1 writes stale output (step_index 4) and finishes IDLE.
    await appendTranscript(brainDir, 'conv-iso', {
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      model: 'gemini-4-neon-xhigh',
      content: 'STALE_CANCELLED_OUTPUT',
    });
    runState = 'RUN_STATE_IDLE';

    // Wait until Job 2 actually dispatches (after Turn 1 drained!).
    await waitFor(
      () => runner.calls.length,
      (len) => len === 2,
    );
    // Keep Turn 2 running so we verify it does NOT grab step_index 4!
    runState = 'RUN_STATE_RUNNING';

    // Verify Job 1 remains cancelled with NO output leaked.
    const job1After = manager.getJob(job1.jobId);
    expect(job1After?.status).toBe('cancelled');
    expect(job1After?.content).toBeUndefined();

    // Job 2 must NOT finish with step_index 4.
    await new Promise((r) => setTimeout(r, 40));
    expect(manager.getJob(job2.jobId)?.status).toBe('running');
    expect(manager.getJob(job2.jobId)?.content).toBeUndefined();

    // Turn 2 finally writes step_index 6 and becomes IDLE.
    await appendTranscript(brainDir, 'conv-iso', {
      step_index: 6,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      model: 'gemini-4-hydrogen-high',
      content: 'FRESH_TURN_2_OUTPUT',
    });
    runState = 'RUN_STATE_IDLE';

    const job2Done = await waitFor(
      () => manager.getJob(job2.jobId),
      (j) => j?.status === 'done',
    );
    expect(job2Done?.content).toBe('FRESH_TURN_2_OUTPUT');
    expect(job2Done?.stepIndex).toBe(6);
    expect(job2Done?.modelUsed).toBe('gemini-4-hydrogen-high');

    await manager.shutdown();
  });

  it('queues ask strictly after /compact and degrades safely without archiving when /compact errors', async () => {
    const brainDir = await makeTempBrain();
    let runState = 'RUN_STATE_RUNNING';
    let releaseCompact = false;

    const runner = createMockRunner({
      compact: async (convId) => {
        runner.calls.push({ method: 'compact', args: { conversationId: convId } });
        if (convId === 'conv-compact-err') {
          throw new Error('/compact unsupported in this version');
        }
        await waitFor(
          () => releaseCompact,
          (v) => v,
        );
        return { rawOutput: '{"ok":true}' };
      },
    });

    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ state: { runState } }), { status: 200 }),
    ) as unknown as typeof fetch;

    const manager = new SessionManager({
      runner,
      transcriptReader: new TranscriptReader({ brainDir }),
      fetchFn,
      lsAddress: '127.0.0.1:59999',
      csrfToken: 'tok',
      pollIntervalMs: 15,
      compactIdleGraceMs: 20,
      idleGraceMs: 20,
    });

    // 1. Sequential ordering: /compact first, ask queued behind it.
    const compactJob = manager.enqueueCompact({ conversationId: 'conv-seq' });
    const askJob = manager.enqueueAsk({
      conversationId: 'conv-seq',
      model: 'flash',
      prompt: '压缩后提问',
    });
    expect(compactJob.status).toBe('compacting');
    expect(askJob.status).toBe('queued');

    await waitFor(
      () => runner.calls.length,
      (len) => len === 1,
    );
    expect(runner.calls[0].method).toBe('compact');
    await new Promise((r) => setTimeout(r, 30));
    expect(runner.calls).toHaveLength(1); // ask has NOT jumped ahead

    releaseCompact = true;
    runState = 'RUN_STATE_IDLE';

    await waitFor(
      () => manager.getJob(compactJob.jobId),
      (j) => j?.status === 'done',
    );
    await waitFor(
      () => runner.calls.length,
      (len) => len === 2,
    );
    expect(runner.calls[1].method).toBe('sendMessage');
    await appendTranscript(brainDir, 'conv-seq', {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: '压缩后正常回复',
    });
    const askDone = await waitFor(
      () => manager.getJob(askJob.jobId),
      (j) => j?.status === 'done',
    );
    expect(askDone?.content).toBe('压缩后正常回复');

    // 2. Error degradation: /compact fails, session preserved, next ask still uses same convId.
    const errCompactJob = manager.enqueueCompact({ conversationId: 'conv-compact-err' });
    const errCompactRes = await waitFor(
      () => manager.getJob(errCompactJob.jobId),
      (j) => j?.status === 'done',
    );
    expect(errCompactRes?.compactWarning).toContain('/compact unsupported');

    const followUp = manager.enqueueAsk({
      conversationId: 'conv-compact-err',
      model: 'pro',
      prompt: '降级后继续原会话',
    });
    await appendTranscript(brainDir, 'conv-compact-err', {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: '原会话继续可用',
    });
    const followDone = await waitFor(
      () => manager.getJob(followUp.jobId),
      (j) => j?.status === 'done',
    );
    expect(followDone?.conversationId).toBe('conv-compact-err');
    expect(followDone?.content).toBe('原会话继续可用');
    // Confirm never created a replacement conversation for conv-compact-err.
    expect(runner.calls.filter((c) => c.method === 'newConversation')).toHaveLength(0);

    await manager.shutdown();
  });

  it('locks conversation lane when a second request arrives while auto-created first turn is still running', async () => {
    const brainDir = await makeTempBrain();
    const runner = createMockRunner();
    let runState = 'RUN_STATE_RUNNING';

    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ state: { runState } }), { status: 200 }),
    ) as unknown as typeof fetch;

    const manager = new SessionManager({
      runner,
      transcriptReader: new TranscriptReader({ brainDir }),
      fetchFn,
      lsAddress: '127.0.0.1:59999',
      csrfToken: 'tok',
      pollIntervalMs: 15,
      idleGraceMs: 20,
    });

    const job1 = manager.enqueueAsk({
      conversationId: null,
      model: 'gemini-4-neon-xhigh',
      prompt: '首次创建会话',
    });
    await waitFor(
      () => manager.getJob(job1.jobId)?.conversationId,
      (id) => id === 'conv-perm-1',
    );

    const job2 = manager.enqueueAsk({
      conversationId: 'conv-perm-1',
      model: 'flash',
      prompt: '等待首次轮次完成',
    });
    expect(job2.status).toBe('queued');
    await new Promise((r) => setTimeout(r, 40));
    expect(runner.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);

    await appendTranscript(brainDir, 'conv-perm-1', {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: '首轮回复',
    });
    runState = 'RUN_STATE_IDLE';

    await waitFor(
      () => manager.getJob(job1.jobId),
      (j) => j?.status === 'done',
    );
    await waitFor(
      () => runner.calls.filter((c) => c.method === 'sendMessage').length,
      (n) => n === 1,
    );
    await appendTranscript(brainDir, 'conv-perm-1', {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: '次轮回复',
    });
    const job2Done = await waitFor(
      () => manager.getJob(job2.jobId),
      (j) => j?.status === 'done',
    );
    expect(job2Done?.content).toBe('次轮回复');

    await manager.shutdown();
  });
});
