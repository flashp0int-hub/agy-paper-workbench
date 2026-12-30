import crypto from 'node:crypto';
import type {
  SidecarAskRequest,
  SidecarAskResponse,
  SidecarCancelResponse,
  SidecarCompactRequest,
  SidecarCompactResponse,
  SidecarJobResponse,
  SidecarJobState,
} from '../shared/types';
import type { AgentApiRunner } from './agentapi-runner';
import { TranscriptReader } from './transcript-reader';

type RunState = 'RUN_STATE_IDLE' | 'RUN_STATE_RUNNING' | 'RUN_STATE_CANCELLING' | string;

interface InternalJob {
  jobId: string;
  kind: 'ask' | 'compact';
  conversationId: string | null;
  laneKey: string | null;
  title?: string;
  model?: string;
  prompt?: string;
  status: SidecarJobState;
  cancelled: boolean;
  createdAtMs: number;
  finishedAtMs?: number;
  baselineStepIndex: number;
  content?: string;
  modelUsed?: string;
  stepIndex?: number;
  error?: string;
  compactWarning?: string;
  queueNote?: string;
}

interface ConversationLane {
  key: string;
  runningJob: InternalJob | null;
  queue: InternalJob[];
  pumping: boolean;
}

export interface SessionManagerOptions {
  runner: AgentApiRunner;
  transcriptReader: TranscriptReader;
  fetchFn?: typeof fetch;
  lsAddress?: string;
  csrfToken?: string;
  pollIntervalMs?: number;
  idleGraceMs?: number;
  compactIdleGraceMs?: number;
  compactFallbackWaitMs?: number;
  fullFlushGraceMs?: number;
  jobTimeoutMs?: number;
  maxRetainedFinishedJobs?: number;
  nowFn?: () => number;
  logger?: (message: string) => void;
}

const ACTIVE_STATES = new Set<SidecarJobState>([
  'queued',
  'draining_previous',
  'compacting',
  'running',
]);

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Manages permanent Antigravity conversations (NEVER archiving or deleting),
 * per-conversation FIFO mutex serialization, dual completion polling
 * (`ConversationService/GetConversation` + `transcript.jsonl` fallback),
 * sequential `/compact` with safe non-archiving degradation, and UI soft-cancel
 * with turn-index isolation (`draining_previous`).
 */
export class SessionManager {
  private readonly runner: AgentApiRunner;
  private readonly transcriptReader: TranscriptReader;
  private readonly fetchFn: typeof fetch;
  private readonly lsAddress: string | undefined;
  private readonly csrfToken: string | undefined;
  private readonly pollIntervalMs: number;
  private readonly idleGraceMs: number;
  private readonly compactIdleGraceMs: number;
  private readonly compactFallbackWaitMs: number;
  private readonly fullFlushGraceMs: number;
  private readonly jobTimeoutMs: number;
  private readonly maxRetainedFinishedJobs: number;
  private readonly nowFn: () => number;
  private readonly logger: (message: string) => void;

  private readonly jobs = new Map<string, InternalJob>();
  private readonly lanes = new Map<string, ConversationLane>();
  private readonly abortController = new AbortController();
  private shutdownRequested = false;

  constructor(options: SessionManagerOptions) {
    this.runner = options.runner;
    this.transcriptReader = options.transcriptReader;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.lsAddress = options.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS;
    this.csrfToken = options.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN;
    this.pollIntervalMs = options.pollIntervalMs ?? 600;
    this.idleGraceMs = options.idleGraceMs ?? 1500;
    this.compactIdleGraceMs = options.compactIdleGraceMs ?? 1200;
    this.compactFallbackWaitMs = options.compactFallbackWaitMs ?? 1500;
    this.fullFlushGraceMs = options.fullFlushGraceMs ?? 2000;
    this.jobTimeoutMs = options.jobTimeoutMs ?? 10 * 60 * 1000;
    this.maxRetainedFinishedJobs = options.maxRetainedFinishedJobs ?? 500;
    this.nowFn = options.nowFn ?? Date.now;
    this.logger = options.logger ?? ((msg) => console.error(`[sidecar] ${msg}`));
  }

  getActiveJobCount(): number {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (ACTIVE_STATES.has(job.status)) count += 1;
    }
    return count;
  }

  enqueueAsk(req: SidecarAskRequest): SidecarAskResponse {
    const jobId = crypto.randomUUID();
    const convId = req.conversationId?.trim() || null;
    const laneKey = convId ? `conv:${convId}` : `new:${jobId}`;

    const job: InternalJob = {
      jobId,
      kind: 'ask',
      conversationId: convId,
      laneKey,
      title: req.title,
      model: req.model,
      prompt: req.prompt,
      status: 'running',
      cancelled: false,
      createdAtMs: this.nowFn(),
      baselineStepIndex: -1,
    };

    const lane = this.getOrCreateLane(laneKey);
    const initialStatus = this.classifyEnqueueStatus(lane, 'running');
    job.status = initialStatus;
    if (initialStatus === 'draining_previous') {
      job.queueNote = '等待上一轮后台收尾…';
    }

    this.jobs.set(jobId, job);
    lane.queue.push(job);
    this.pumpLane(lane);

    const response: SidecarAskResponse = {
      jobId: job.jobId,
      conversationId: job.conversationId,
      status: initialStatus,
    };
    if (job.queueNote) response.queueNote = job.queueNote;
    return response;
  }

  enqueueCompact(req: SidecarCompactRequest): SidecarCompactResponse {
    const convId = req.conversationId.trim();
    const jobId = crypto.randomUUID();
    const laneKey = `conv:${convId}`;

    const job: InternalJob = {
      jobId,
      kind: 'compact',
      conversationId: convId,
      laneKey,
      status: 'compacting',
      cancelled: false,
      createdAtMs: this.nowFn(),
      baselineStepIndex: -1,
    };

    const lane = this.getOrCreateLane(laneKey);
    const initialStatus = this.classifyEnqueueStatus(lane, 'compacting');
    job.status = initialStatus;
    if (initialStatus === 'draining_previous') {
      job.queueNote = '等待上一轮后台收尾…';
    }

    this.jobs.set(jobId, job);
    lane.queue.push(job);
    this.pumpLane(lane);

    return {
      jobId: job.jobId,
      conversationId: convId,
      status: initialStatus,
    };
  }

  getJob(jobId: string): SidecarJobResponse | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;

    let effectiveStatus = job.status;
    let effectiveQueueNote = job.queueNote;

    if (!job.cancelled && (job.status === 'queued' || job.status === 'draining_previous')) {
      const lane = job.laneKey ? this.lanes.get(job.laneKey) : undefined;
      if (lane?.runningJob?.cancelled) {
        effectiveStatus = 'draining_previous';
        effectiveQueueNote = '等待上一轮后台收尾…';
      }
    }

    const endMs = job.finishedAtMs ?? this.nowFn();
    const response: SidecarJobResponse = {
      jobId: job.jobId,
      conversationId: job.conversationId,
      kind: job.kind,
      status: effectiveStatus,
      elapsedMs: Math.max(0, endMs - job.createdAtMs),
    };

    // Never leak output for cancelled jobs.
    if (!job.cancelled) {
      if (job.content !== undefined) response.content = job.content;
      if (job.modelUsed !== undefined) response.modelUsed = job.modelUsed;
      if (job.stepIndex !== undefined) response.stepIndex = job.stepIndex;
      if (job.error !== undefined) response.error = job.error;
      if (job.compactWarning !== undefined) response.compactWarning = job.compactWarning;
      if (effectiveQueueNote !== undefined) response.queueNote = effectiveQueueNote;
    }

    return response;
  }

  cancelJob(jobId: string): SidecarCancelResponse | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;

    const lane = job.laneKey ? this.lanes.get(job.laneKey) : undefined;
    const isRunningOnLane = lane?.runningJob?.jobId === job.jobId;

    // Soft-cancel immediately unblocks UI and discards any output fields.
    if (ACTIVE_STATES.has(job.status)) {
      job.cancelled = true;
      job.status = 'cancelled';
      job.finishedAtMs = this.nowFn();
      job.content = undefined;
      job.modelUsed = undefined;
      job.stepIndex = undefined;
      job.error = undefined;
      job.compactWarning = undefined;
      job.queueNote = undefined;

      // Mark queued successors as draining_previous when cancelling an in-flight turn.
      if (isRunningOnLane && lane) {
        for (const waiting of lane.queue) {
          if (!waiting.cancelled) {
            waiting.status = 'draining_previous';
            waiting.queueNote = '等待上一轮后台收尾…';
          }
        }
      }
    }

    return {
      jobId: job.jobId,
      status: 'cancelled',
      draining: isRunningOnLane,
    };
  }

  async shutdown(): Promise<void> {
    this.shutdownRequested = true;
    this.abortController.abort();
  }

  private getOrCreateLane(laneKey: string): ConversationLane {
    let lane = this.lanes.get(laneKey);
    if (!lane) {
      lane = { key: laneKey, runningJob: null, queue: [], pumping: false };
      this.lanes.set(laneKey, lane);
    }
    return lane;
  }

  private classifyEnqueueStatus<T extends 'running' | 'compacting'>(
    lane: ConversationLane,
    idleStatus: T,
  ): 'queued' | 'draining_previous' | T {
    if (lane.runningJob) {
      return lane.runningJob.cancelled ? 'draining_previous' : 'queued';
    }
    if (lane.queue.length > 0) {
      return 'queued';
    }
    return idleStatus;
  }

  private pruneFinishedJobs(): void {
    if (this.jobs.size <= this.maxRetainedFinishedJobs) return;
    const finished: InternalJob[] = [];
    for (const job of this.jobs.values()) {
      if (!ACTIVE_STATES.has(job.status)) finished.push(job);
    }
    finished.sort((a, b) => (a.finishedAtMs ?? a.createdAtMs) - (b.finishedAtMs ?? b.createdAtMs));
    const excess = this.jobs.size - this.maxRetainedFinishedJobs;
    for (let i = 0; i < excess && i < finished.length; i += 1) {
      this.jobs.delete(finished[i].jobId);
    }
  }

  private pumpLane(lane: ConversationLane): void {
    if (lane.pumping || lane.runningJob) return;
    lane.pumping = true;

    void (async () => {
      try {
        while (!this.shutdownRequested && lane.queue.length > 0) {
          const job = lane.queue.shift()!;
          if (job.cancelled) {
            continue;
          }

          lane.runningJob = job;
          job.queueNote = undefined;

          try {
            if (job.kind === 'ask') {
              await this.executeAskJob(job, lane);
            } else {
              await this.executeCompactJob(job);
            }
          } catch (err) {
            if (!job.cancelled) {
              if (job.kind === 'compact') {
                job.status = 'done';
                job.compactWarning = `自动 /compact 失败，已安全保留并继续使用当前永久会话：${errorMessage(err)}`;
              } else {
                job.status = 'error';
                job.error = errorMessage(err);
              }
              job.finishedAtMs = this.nowFn();
            }
          } finally {
            if (lane.runningJob?.jobId === job.jobId) {
              lane.runningJob = null;
            }
            // If this job started on a synthetic `new:<jobId>` lane and bound to a
            // real `conv:<id>` lane, release the real lane mutex as well.
            if (job.laneKey && job.laneKey !== lane.key) {
              const boundLane = this.lanes.get(job.laneKey);
              if (boundLane?.runningJob?.jobId === job.jobId) {
                boundLane.runningJob = null;
                this.pumpLane(boundLane);
              }
            }
            this.pruneFinishedJobs();
          }
        }
      } finally {
        lane.pumping = false;
        if (!this.shutdownRequested && lane.queue.length > 0) {
          this.pumpLane(lane);
        }
      }
    })();
  }

  private bindJobToConversationLane(job: InternalJob, convId: string, originalLane: ConversationLane): void {
    const convLaneKey = `conv:${convId}`;
    if (originalLane.key === convLaneKey) return;
    const convLane = this.getOrCreateLane(convLaneKey);
    if (!convLane.runningJob) {
      convLane.runningJob = job;
      job.laneKey = convLaneKey;
    }
  }

  private async executeAskJob(job: InternalJob, lane: ConversationLane): Promise<void> {
    job.status = 'running';

    let convId = job.conversationId;
    if (!convId) {
      // Auto-create permanent conversation on first ask.
      job.baselineStepIndex = -1;
      const created = await this.runner.newConversation({
        model: job.model,
        title: job.title,
        prompt: job.prompt ?? '',
      });
      convId = created.conversationId;
      job.conversationId = convId;
      this.bindJobToConversationLane(job, convId, lane);
    } else {
      // Snapshot baseline strictly before sending message to isolate this turn.
      job.baselineStepIndex = await this.transcriptReader.getBaselineStepIndex(convId);
      await this.runner.sendMessage({
        conversationId: convId,
        asUser: true,
        model: job.model,
        content: job.prompt ?? '',
      });
    }

    const turnStartMs = this.nowFn();
    await this.waitForAskCompletion(job, convId, turnStartMs);
  }

  private async executeCompactJob(job: InternalJob): Promise<void> {
    const convId = job.conversationId!;
    job.status = 'compacting';
    job.baselineStepIndex = await this.transcriptReader.getBaselineStepIndex(convId);

    try {
      await this.runner.compact(convId);
    } catch (err) {
      const msg = errorMessage(err);
      this.logger(`compact degraded safely for ${convId}: ${msg}`);
      if (!job.cancelled) {
        job.status = 'done';
        job.compactWarning = `当前 Antigravity 版本暂不支持 /compact，已保留当前永久会话：${msg}`;
        job.finishedAtMs = this.nowFn();
      }
      return;
    }

    const turnStartMs = this.nowFn();
    await this.waitForCompactCompletion(job, convId, turnStartMs);
  }

  private async queryRunState(conversationId: string): Promise<RunState | null> {
    if (!this.lsAddress || !this.csrfToken) {
      return null;
    }

    const baseUrl = /^https?:\/\//i.test(this.lsAddress)
      ? this.lsAddress.replace(/\/$/, '')
      : `http://${this.lsAddress}`;
    const url = `${baseUrl}/product.v1.ConversationService/GetConversation`;

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': this.csrfToken,
        },
        body: JSON.stringify({ conversationId }),
        signal: this.abortController.signal,
      });

      if (!res.ok) return null;
      const body = (await res.json()) as {
        state?: { runState?: unknown };
        conversation?: { state?: { runState?: unknown } };
      };
      const runState = body?.state?.runState ?? body?.conversation?.state?.runState;
      return typeof runState === 'string' ? runState : null;
    } catch {
      return null;
    }
  }

  private async waitForAskCompletion(
    job: InternalJob,
    conversationId: string,
    turnStartMs: number,
  ): Promise<void> {
    let sawRunning = false;
    let firstIdleAfterDoneMs: number | null = null;

    while (!this.shutdownRequested) {
      const now = this.nowFn();
      const elapsedTurnMs = now - turnStartMs;

      if (elapsedTurnMs > this.jobTimeoutMs) {
        if (!job.cancelled) {
          job.status = 'error';
          job.error = `Turn timed out after ${this.jobTimeoutMs}ms`;
          job.finishedAtMs = now;
        }
        return;
      }

      const [runState, progress, finalResp] = await Promise.all([
        this.queryRunState(conversationId),
        this.transcriptReader.inspectProgress(conversationId, job.baselineStepIndex),
        this.transcriptReader.extractFinalResponse(conversationId, job.baselineStepIndex, {
          allowTruncatedFallback: false,
        }),
      ]);

      if (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING') {
        sawRunning = true;
        firstIdleAfterDoneMs = null;
      }

      const isPrimaryIdle = runState === 'RUN_STATE_IDLE';
      const primaryAvailable = runState !== null;

      if (primaryAvailable) {
        if (isPrimaryIdle) {
          const turnLooksFinished =
            sawRunning ||
            finalResp !== null ||
            progress.hasNewSteps ||
            elapsedTurnMs >= this.idleGraceMs;

          if (turnLooksFinished) {
            if (finalResp) {
              // Turn is idle and we have the complete non-truncated final response.
              if (!job.cancelled) {
                job.status = 'done';
                job.content = finalResp.content;
                job.stepIndex = finalResp.stepIndex;
                if (finalResp.model) job.modelUsed = finalResp.model;
                job.finishedAtMs = now;
              }
              return;
            }

            // Wait briefly for `transcript.jsonl` / `transcript_full.jsonl` flush after IDLE.
            if (firstIdleAfterDoneMs === null) {
              firstIdleAfterDoneMs = now;
            }
            if (now - firstIdleAfterDoneMs >= this.fullFlushGraceMs) {
              if (!job.cancelled) {
                if (progress.errorMessage) {
                  job.status = 'error';
                  job.error = progress.errorMessage;
                } else {
                  job.status = 'error';
                  job.error = 'Conversation returned IDLE without a final PLANNER_RESPONSE content';
                }
                job.finishedAtMs = now;
              }
              return;
            }
          }
        }
      } else {
        // Secondary fallback: transcript.jsonl polling only.
        if (finalResp && !progress.hasRunningStep) {
          if (!job.cancelled) {
            job.status = 'done';
            job.content = finalResp.content;
            job.stepIndex = finalResp.stepIndex;
            if (finalResp.model) job.modelUsed = finalResp.model;
            job.finishedAtMs = now;
          }
          return;
        }
        if (progress.errorMessage && !progress.hasRunningStep) {
          if (!job.cancelled) {
            job.status = 'error';
            job.error = progress.errorMessage;
            job.finishedAtMs = now;
          }
          return;
        }
      }

      await delay(this.pollIntervalMs, this.abortController.signal);
    }
  }

  private async waitForCompactCompletion(
    job: InternalJob,
    conversationId: string,
    turnStartMs: number,
  ): Promise<void> {
    let sawRunning = false;

    while (!this.shutdownRequested) {
      const now = this.nowFn();
      const elapsedTurnMs = now - turnStartMs;

      if (elapsedTurnMs > this.jobTimeoutMs) {
        if (!job.cancelled) {
          job.status = 'done';
          job.compactWarning = `自动 /compact 超时，已保留当前永久会话继续写作。`;
          job.finishedAtMs = now;
        }
        return;
      }

      const [runState, progress] = await Promise.all([
        this.queryRunState(conversationId),
        this.transcriptReader.inspectProgress(conversationId, job.baselineStepIndex),
      ]);

      if (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING') {
        sawRunning = true;
      }

      const primaryAvailable = runState !== null;
      if (primaryAvailable) {
        if (
          runState === 'RUN_STATE_IDLE' &&
          (sawRunning || progress.hasNewSteps || elapsedTurnMs >= this.compactIdleGraceMs)
        ) {
          if (!job.cancelled) {
            job.status = 'done';
            if (progress.errorMessage) {
              job.compactWarning = `/compact 返回异常，已安全保留当前永久会话：${progress.errorMessage}`;
            }
            job.finishedAtMs = now;
          }
          return;
        }
      } else {
        // Fallback mode when ConversationService is unavailable.
        const settledInTranscript =
          progress.hasDoneStepAfterBaseline && !progress.hasRunningStep;
        if (settledInTranscript || elapsedTurnMs >= this.compactFallbackWaitMs) {
          if (!job.cancelled) {
            job.status = 'done';
            if (progress.errorMessage) {
              job.compactWarning = `/compact 返回异常，已安全保留当前永久会话：${progress.errorMessage}`;
            }
            job.finishedAtMs = now;
          }
          return;
        }
      }

      await delay(this.pollIntervalMs, this.abortController.signal);
    }
  }
}
