import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type {
  BridgeFileInfo,
  SidecarAskRequest,
  SidecarCompactRequest,
  SidecarHealthResponse,
} from '../shared/types';
import { SIDECAR_ENDPOINTS } from '../shared/types';
import type { AgentApiRunner } from './agentapi-runner';
import { SessionManager } from './session-manager';

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface BridgeServerOptions {
  token: string;
  runner: AgentApiRunner;
  sessionManager: SessionManager;
  host?: string;
  port?: number;
  startedAt?: string;
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function verifyBearerToken(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const supplied = match[1].trim();
  const suppliedBuf = Buffer.from(supplied, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  if (suppliedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(suppliedBuf, expectedBuf);
}

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, 'payload_too_large', `Request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    throw new HttpError(400, 'empty_body', 'JSON request body is required');
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON');
  }
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, 'invalid_job_id', 'Job ID path parameter is not valid URL encoding');
  }
}

function parseAskRequest(body: unknown): SidecarAskRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object');
  }
  const obj = body as Record<string, unknown>;
  if (typeof obj.model !== 'string' || !obj.model.trim()) {
    throw new HttpError(400, 'invalid_model', 'Field "model" must be a non-empty string');
  }
  if (typeof obj.prompt !== 'string' || !obj.prompt.trim()) {
    throw new HttpError(400, 'invalid_prompt', 'Field "prompt" must be a non-empty string');
  }
  if (
    obj.conversationId !== undefined &&
    obj.conversationId !== null &&
    typeof obj.conversationId !== 'string'
  ) {
    throw new HttpError(
      400,
      'invalid_conversation_id',
      'Field "conversationId" must be a string or null',
    );
  }
  if (obj.title !== undefined && typeof obj.title !== 'string') {
    throw new HttpError(400, 'invalid_title', 'Field "title" must be a string');
  }

  return {
    conversationId: typeof obj.conversationId === 'string' ? obj.conversationId : null,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    model: obj.model.trim(),
    prompt: obj.prompt,
  };
}

function parseCompactRequest(body: unknown): SidecarCompactRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object');
  }
  const obj = body as Record<string, unknown>;
  if (typeof obj.conversationId !== 'string' || !obj.conversationId.trim()) {
    throw new HttpError(
      400,
      'invalid_conversation_id',
      'Field "conversationId" must be a non-empty string',
    );
  }
  return { conversationId: obj.conversationId.trim() };
}

/**
 * Generates a cryptographically strong 32-byte hex Bearer token.
 */
export function generateBridgeToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Atomically writes `<dataDir>/bridge.json` with restrictive `0600` permissions.
 */
export async function writeBridgeFileAtomic(dataDir: string, info: BridgeFileInfo): Promise<string> {
  await fs.mkdir(dataDir, { recursive: true });
  const targetPath = path.join(dataDir, 'bridge.json');
  const tmpPath = path.join(
    dataDir,
    `bridge.json.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  const content = JSON.stringify(info, null, 2);

  await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmpPath, targetPath);
  try {
    await fs.chmod(targetPath, 0o600);
  } catch {
    // Best-effort on filesystems (e.g. Windows) where POSIX mode bits are advisory.
  }
  return targetPath;
}

/**
 * Removes `<dataDir>/bridge.json` only if it is owned by `expectedPid`.
 */
export async function removeBridgeFileIfOwned(dataDir: string, expectedPid: number): Promise<void> {
  const targetPath = path.join(dataDir, 'bridge.json');
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<BridgeFileInfo>;
    if (parsed.pid === expectedPid) {
      await fs.unlink(targetPath);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      // Ignore cleanup errors during shutdown.
    }
  }
}

export class BridgeServer {
  private readonly token: string;
  private readonly runner: AgentApiRunner;
  private readonly sessionManager: SessionManager;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly startedAt: string;
  private readonly startedAtMs: number;
  private readonly server: http.Server;

  constructor(options: BridgeServerOptions) {
    this.token = options.token;
    this.runner = options.runner;
    this.sessionManager = options.sessionManager;
    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 0;
    this.startedAt = options.startedAt ?? new Date().toISOString();
    this.startedAtMs = Date.now();

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }

  async start(): Promise<{ port: number; host: string }> {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.requestedPort, this.host);
    });

    const address = this.server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Bridge server failed to bind a TCP port');
    }
    return { port: address.port, host: this.host };
  }

  async close(): Promise<void> {
    if (!this.server.listening) return;
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!verifyBearerToken(req.headers.authorization, this.token)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    const method = req.method ?? 'GET';
    let pathname = '/';
    try {
      const parsedUrl = new URL(req.url ?? '/', `http://${this.host}`);
      pathname = parsedUrl.pathname;
    } catch {
      sendJson(res, 400, { error: 'invalid_url' });
      return;
    }

    try {
      if (pathname === SIDECAR_ENDPOINTS.health) {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        const health: SidecarHealthResponse = {
          ok: true,
          pid: process.pid,
          startedAt: this.startedAt,
          agentapiAvailable: this.runner.isAvailable(),
          agentapiPath: this.runner.getExecutablePath(),
          activeJobCount: this.sessionManager.getActiveJobCount(),
          uptimeMs: Math.max(0, Date.now() - this.startedAtMs),
        };
        sendJson(res, 200, health);
        return;
      }

      if (pathname === SIDECAR_ENDPOINTS.sessionAsk) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        const askReq = parseAskRequest(await readJsonBody(req));
        const created = this.sessionManager.enqueueAsk(askReq);
        sendJson(res, 202, created);
        return;
      }

      if (pathname === SIDECAR_ENDPOINTS.sessionCompact) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        const compactReq = parseCompactRequest(await readJsonBody(req));
        const created = this.sessionManager.enqueueCompact(compactReq);
        sendJson(res, 202, created);
        return;
      }

      const cancelMatch = pathname.match(/^\/jobs\/([^/]+)\/cancel$/);
      if (cancelMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        const jobId = safeDecodeSegment(cancelMatch[1]);
        const cancelled = this.sessionManager.cancelJob(jobId);
        if (!cancelled) {
          sendJson(res, 404, { error: 'job_not_found' });
          return;
        }
        sendJson(res, 200, cancelled);
        return;
      }

      const jobMatch = pathname.match(/^\/jobs\/([^/]+)$/);
      if (jobMatch) {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'method_not_allowed' });
          return;
        }
        const jobId = safeDecodeSegment(jobMatch[1]);
        const job = this.sessionManager.getJob(jobId);
        if (!job) {
          sendJson(res, 404, { error: 'job_not_found' });
          return;
        }
        sendJson(res, 200, job);
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: 'internal_error', message });
    }
  }
}
