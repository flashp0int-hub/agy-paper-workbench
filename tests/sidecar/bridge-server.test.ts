import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentApiRunner } from '../../src/sidecar/agentapi-runner';
import {
  BridgeServer,
  generateBridgeToken,
  removeBridgeFileIfOwned,
  writeBridgeFileAtomic,
} from '../../src/sidecar/bridge-server';
import { parseDataDirArg } from '../../src/sidecar/index';
import { SessionManager } from '../../src/sidecar/session-manager';
import { TranscriptReader } from '../../src/sidecar/transcript-reader';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('BridgeServer & bridge.json helpers', () => {
  it('parses --data-dir forms and env fallbacks', () => {
    const abs = path.resolve('custom-data');
    expect(parseDataDirArg([`--data-dir=${abs}`], {})).toBe(abs);
    expect(parseDataDirArg(['--data-dir', abs], {})).toBe(abs);
    expect(parseDataDirArg([], { ANTIGRAVITY_EXECUTABLE_DATA_DIR: abs })).toBe(abs);
    expect(parseDataDirArg([], { PLUGIN_DATA: abs })).toBe(abs);
    expect(parseDataDirArg([], {})).toBeNull();
  });

  it('writes bridge.json atomically and only removes it when PID matches', async () => {
    const dataDir = await makeTempDir('pw-bridge-file-');
    const token = generateBridgeToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const bridgePath = await writeBridgeFileAtomic(dataDir, {
      port: 43210,
      token,
      pid: 99991,
      startedAt: '2026-12-29T00:00:00Z',
    });

    const parsed = JSON.parse(await fs.readFile(bridgePath, 'utf8'));
    expect(parsed).toEqual({
      port: 43210,
      token,
      pid: 99991,
      startedAt: '2026-12-29T00:00:00Z',
    });

    // Different PID must NOT delete the file.
    await removeBridgeFileIfOwned(dataDir, 12345);
    expect(JSON.parse(await fs.readFile(bridgePath, 'utf8')).pid).toBe(99991);

    // Matching PID removes the file.
    await removeBridgeFileIfOwned(dataDir, 99991);
    await expect(fs.access(bridgePath)).rejects.toThrow();
  });

  it('enforces Bearer token 401 across all endpoints and serves full job lifecycle', async () => {
    const brainDir = await makeTempDir('pw-http-brain-');
    const convId = 'conv-http-1';
    const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
    await fs.mkdir(logsDir, { recursive: true });

    const runner: AgentApiRunner = {
      isAvailable: () => true,
      getExecutablePath: () => 'mock-agentapi',
      newConversation: async () => ({
        conversationId: convId,
        rawOutput: `{"conversationId":"${convId}"}`,
      }),
      sendMessage: async () => {
        await fs.writeFile(
          path.join(logsDir, 'transcript.jsonl'),
          `${JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            model: 'gemini-4-neon-xhigh',
            thinking: 'SECRET_HTTP_THINKING',
            content: 'HTTP 桥接返回正文',
          })}\n`,
          'utf8',
        );
        return { rawOutput: '{"ok":true}' };
      },
      compact: async () => {
        throw new Error('compact unavailable');
      },
      getConversationMetadata: async () => ({ id: convId }),
    };

    const token = generateBridgeToken();
    const sessionManager = new SessionManager({
      runner,
      transcriptReader: new TranscriptReader({ brainDir }),
      lsAddress: undefined,
      csrfToken: undefined,
      pollIntervalMs: 15,
    });
    const server = new BridgeServer({
      token,
      runner,
      sessionManager,
      host: '127.0.0.1',
      port: 0,
    });

    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    try {
      // 401 enforcement on all endpoints with missing or wrong tokens
      for (const [method, endpoint] of [
        ['GET', '/health'],
        ['POST', '/session/ask'],
        ['POST', '/session/compact'],
        ['GET', '/jobs/abc'],
        ['POST', '/jobs/abc/cancel'],
      ] as const) {
        const resMissing = await fetch(`${baseUrl}${endpoint}`, { method });
        expect(resMissing.status).toBe(401);

        const resWrong = await fetch(`${baseUrl}${endpoint}`, {
          method,
          headers: { Authorization: 'Bearer deadbeef' },
        });
        expect(resWrong.status).toBe(401);
      }

      // Valid /health
      const healthRes = await fetch(`${baseUrl}/health`, { headers: authHeaders });
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        ok: boolean;
        agentapiAvailable: boolean;
        pid: number;
      };
      expect(health.ok).toBe(true);
      expect(health.agentapiAvailable).toBe(true);
      expect(health.pid).toBe(process.pid);

      // Invalid JSON / malformed job id / missing job
      expect(
        (
          await fetch(`${baseUrl}/session/ask`, {
            method: 'POST',
            headers: authHeaders,
            body: '{bad json',
          })
        ).status,
      ).toBe(400);
      expect((await fetch(`${baseUrl}/jobs/%E0%A4%A`, { headers: authHeaders })).status).toBe(400);
      expect((await fetch(`${baseUrl}/jobs/does-not-exist`, { headers: authHeaders })).status).toBe(
        404,
      );

      // Full ask flow
      const askRes = await fetch(`${baseUrl}/session/ask`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          conversationId: convId,
          model: 'gemini-4-neon-xhigh',
          prompt: '请润色本段',
        }),
      });
      expect(askRes.status).toBe(202);
      const askBody = (await askRes.json()) as { jobId: string; status: string };
      expect(askBody.jobId).toBeTruthy();

      let polled: Record<string, unknown> | null = null;
      for (let i = 0; i < 60; i += 1) {
        const res = await fetch(`${baseUrl}/jobs/${askBody.jobId}`, { headers: authHeaders });
        expect(res.status).toBe(200);
        polled = (await res.json()) as Record<string, unknown>;
        if (polled.status === 'done') break;
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(polled?.status).toBe('done');
      expect(polled?.content).toBe('HTTP 桥接返回正文');
      expect(polled?.modelUsed).toBe('gemini-4-neon-xhigh');
      expect(JSON.stringify(polled)).not.toContain('SECRET_HTTP_THINKING');

      // Sequential /compact error degradation
      const compactRes = await fetch(`${baseUrl}/session/compact`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ conversationId: convId }),
      });
      expect(compactRes.status).toBe(202);
      const compactBody = (await compactRes.json()) as { jobId: string };
      let compactPolled: Record<string, unknown> | null = null;
      for (let i = 0; i < 40; i += 1) {
        const res = await fetch(`${baseUrl}/jobs/${compactBody.jobId}`, { headers: authHeaders });
        compactPolled = (await res.json()) as Record<string, unknown>;
        if (compactPolled.status === 'done') break;
        await new Promise((r) => setTimeout(r, 15));
      }
      expect(compactPolled?.status).toBe('done');
      expect(String(compactPolled?.compactWarning)).toContain('compact unavailable');

      // Cancel endpoint returns 200 cancelled
      const cancelRes = await fetch(`${baseUrl}/jobs/${askBody.jobId}/cancel`, {
        method: 'POST',
        headers: authHeaders,
      });
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({
        jobId: askBody.jobId,
        status: 'cancelled',
        draining: false,
      });
    } finally {
      await sessionManager.shutdown();
      await server.close();
    }
  });
});
