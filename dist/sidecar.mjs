import { createRequire as __pwCreateRequire } from 'node:module';
import { fileURLToPath as __pwFileURLToPath } from 'node:url';
import { dirname as __pwDirname } from 'node:path';
const require = __pwCreateRequire(import.meta.url);
const __filename = __pwFileURLToPath(import.meta.url);
const __dirname = __pwDirname(__filename);

// src/sidecar/index.ts
import path4 from "node:path";
import { fileURLToPath } from "node:url";

// src/sidecar/agentapi-runner.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function isExistingFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
function isExecutableFile(filePath, platform) {
  if (!isExistingFile(filePath)) return false;
  if (platform === "win32") return true;
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function resolveWindowsBatchShim(batPath) {
  let content;
  try {
    const stat = fs.statSync(batPath);
    if (stat.size > 8192) return null;
    content = fs.readFileSync(batPath, "utf8");
  } catch {
    return null;
  }
  const agentapiMatch = content.match(
    /^\s*(?:@echo\s+off\s*[\r\n]+)?\s*@?"([^"\r\n]+)"\s+agentapi\s+%\*\s*$/i
  );
  if (agentapiMatch && isExistingFile(agentapiMatch[1])) {
    return {
      displayPath: batPath,
      command: agentapiMatch[1],
      prefixArgs: ["agentapi"],
      viaCmdShell: false
    };
  }
  const nodeShimMatch = content.match(
    /^\s*(?:@echo\s+off\s*[\r\n]+)?\s*@?node(?:\.exe)?\s+"([^"\r\n]+)"\s+%\*\s*$/i
  );
  if (nodeShimMatch && isExistingFile(nodeShimMatch[1])) {
    return {
      displayPath: batPath,
      command: process.execPath,
      prefixArgs: [nodeShimMatch[1]],
      viaCmdShell: false
    };
  }
  return null;
}
function finalizeCandidate(candidatePath, platform, prefixArgs = []) {
  if (platform === "win32" && /\.(bat|cmd)$/i.test(candidatePath)) {
    const resolvedShim = resolveWindowsBatchShim(candidatePath);
    if (resolvedShim) return resolvedShim;
    return {
      displayPath: candidatePath,
      command: candidatePath,
      prefixArgs,
      viaCmdShell: true
    };
  }
  return {
    displayPath: candidatePath,
    command: candidatePath,
    prefixArgs,
    viaCmdShell: false
  };
}
function discoverAgentApiCommand(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? (platform === "win32" ? env.USERPROFILE || os.homedir() : os.homedir());
  if (options.executablePath) {
    if (isExistingFile(options.executablePath)) {
      return finalizeCandidate(options.executablePath, platform);
    }
    return null;
  }
  const pathValue = env.PATH ?? env.Path ?? "";
  const pathDirs = pathValue.split(path.delimiter).filter(Boolean);
  const pathNames = platform === "win32" ? ["agentapi.exe", "agentapi.bat", "agentapi.cmd", "agentapi"] : ["agentapi"];
  for (const dir of pathDirs) {
    for (const name of pathNames) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate, platform)) {
        return finalizeCandidate(candidate, platform);
      }
    }
  }
  if (platform === "win32") {
    const winDefault = path.join(homeDir, ".gemini", "antigravity", "bin", "agentapi.bat");
    if (isExistingFile(winDefault)) {
      return finalizeCandidate(winDefault, platform);
    }
  } else {
    const posixDefault = path.join(homeDir, ".gemini", "antigravity", "bin", "agentapi");
    if (isExecutableFile(posixDefault, platform)) {
      return finalizeCandidate(posixDefault, platform);
    }
  }
  if (env.ANTIGRAVITY_AGENTAPI_EXE && isExistingFile(env.ANTIGRAVITY_AGENTAPI_EXE)) {
    return {
      displayPath: env.ANTIGRAVITY_AGENTAPI_EXE,
      command: env.ANTIGRAVITY_AGENTAPI_EXE,
      prefixArgs: ["agentapi"],
      viaCmdShell: false
    };
  }
  return null;
}
function quoteCmdArg(arg) {
  const sanitized = arg.replace(/\r?\n/g, " ");
  if (sanitized.length === 0) return '""';
  if (!/[\s"&|<>^()]/.test(sanitized)) return sanitized;
  return `"${sanitized.replace(/"/g, '""')}"`;
}
function runProcess(resolved, args, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    const fullArgs = [...resolved.prefixArgs, ...args];
    const spawnCmd = resolved.viaCmdShell ? env.ComSpec || "cmd.exe" : resolved.command;
    const spawnArgs = resolved.viaCmdShell ? ["/d", "/s", "/c", `"${[resolved.command, ...fullArgs].map(quoteCmdArg).join(" ")}"`] : fullArgs;
    const child = spawn(spawnCmd, spawnArgs, {
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: resolved.viaCmdShell,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    const timer = timeoutMs > 0 ? setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`agentapi timed out after ${timeoutMs}ms`));
    }, timeoutMs) : null;
    child.stdout?.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk) => stderrChunks.push(chunk));
    child.once("error", (err) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.once("close", (exitCode) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode
      });
    });
  });
}
function extractStringField(obj, paths) {
  for (const segments of paths) {
    let cursor = obj;
    for (const seg of segments) {
      if (!cursor || typeof cursor !== "object") {
        cursor = void 0;
        break;
      }
      cursor = cursor[seg];
    }
    if (typeof cursor === "string" && cursor.trim().length > 0) {
      return cursor.trim();
    }
  }
  return null;
}
function parseConversationId(rawOutput) {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const extracted = extractStringField(parsed, [
      ["conversationId"],
      ["conversation_id"],
      ["id"],
      ["cascadeId"],
      ["response", "conversationId"],
      ["response", "conversation_id"],
      ["response", "id"],
      ["response", "conversation", "id"],
      ["response", "conversationMetadata", "id"],
      ["conversation", "id"],
      ["metadata", "conversationId"]
    ]);
    if (extracted) return extracted;
  } catch {
  }
  const uuidMatch = trimmed.match(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
  );
  if (uuidMatch) return uuidMatch[0];
  const kvMatch = trimmed.match(/conversation[_ ]?id\s*[:=]\s*([A-Za-z0-9._:-]+)/i);
  if (kvMatch) return kvMatch[1];
  if (!trimmed.includes("\n") && /^[A-Za-z0-9._:-]{4,128}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}
var SpawnAgentApiRunner = class {
  env;
  timeoutMs;
  resolved;
  constructor(options = {}) {
    this.env = options.env ?? process.env;
    this.timeoutMs = options.timeoutMs ?? 6e4;
    this.resolved = discoverAgentApiCommand(options);
  }
  isAvailable() {
    return this.resolved !== null;
  }
  getExecutablePath() {
    return this.resolved?.displayPath ?? null;
  }
  async invoke(args) {
    if (!this.resolved) {
      throw new Error(
        "agentapi executable not found on PATH, ~/.gemini/antigravity/bin/, or ANTIGRAVITY_AGENTAPI_EXE"
      );
    }
    const result = await runProcess(this.resolved, args, this.env, this.timeoutMs);
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
      throw new Error(`agentapi ${args[0]} failed: ${detail}`);
    }
    return result.stdout;
  }
  async newConversation(params) {
    const args = ["new-conversation"];
    if (params.model?.trim()) {
      args.push(`--model=${params.model.trim()}`);
    }
    if (params.title?.trim()) {
      args.push(`--title=${params.title.trim()}`);
    }
    if (params.profile?.trim()) {
      args.push(`--profile=${params.profile.trim()}`);
    }
    args.push(params.prompt);
    const rawOutput = await this.invoke(args);
    const conversationId = parseConversationId(rawOutput);
    if (!conversationId) {
      throw new Error(
        `Unable to parse conversationId from agentapi new-conversation output: ${rawOutput.slice(0, 300)}`
      );
    }
    return { conversationId, rawOutput };
  }
  async sendMessage(params) {
    const asUser = params.asUser !== false;
    const args = ["send-message"];
    if (params.title?.trim()) {
      args.push(`--title=${params.title.trim()}`);
    }
    if (asUser) {
      args.push("--as-user");
      if (params.model?.trim()) {
        args.push(`--model=${params.model.trim()}`);
      }
    }
    args.push(params.conversationId, params.content);
    const rawOutput = await this.invoke(args);
    return { rawOutput };
  }
  async compact(conversationId) {
    const args = ["send-message", "--as-user", conversationId, "/compact"];
    const rawOutput = await this.invoke(args);
    return { rawOutput };
  }
  async getConversationMetadata(conversationId) {
    const rawOutput = await this.invoke(["get-conversation-metadata", conversationId]);
    try {
      const parsed = JSON.parse(rawOutput);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
      throw new Error("response is not a JSON object");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON from agentapi get-conversation-metadata: ${msg}`);
    }
  }
};

// src/sidecar/bridge-server.ts
import crypto from "node:crypto";
import fs2 from "node:fs/promises";
import http from "node:http";
import path2 from "node:path";

// src/shared/types.ts
var SIDECAR_ENDPOINTS = {
  health: "/health",
  sessionAsk: "/session/ask",
  sessionCompact: "/session/compact",
  jobStatus: "/jobs/:jobId",
  jobCancel: "/jobs/:jobId/cancel"
};

// src/sidecar/bridge-server.ts
var MAX_BODY_BYTES = 10 * 1024 * 1024;
function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store"
  });
  res.end(payload);
}
function verifyBearerToken(authHeader, expectedToken) {
  if (!authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const supplied = match[1].trim();
  const suppliedBuf = Buffer.from(supplied, "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  if (suppliedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(suppliedBuf, expectedBuf);
}
var HttpError = class extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
};
async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, "payload_too_large", `Request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    throw new HttpError(400, "empty_body", "JSON request body is required");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON");
  }
}
function safeDecodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "invalid_job_id", "Job ID path parameter is not valid URL encoding");
  }
}
function parseAskRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_request", "Request body must be a JSON object");
  }
  const obj = body;
  if (typeof obj.model !== "string" || !obj.model.trim()) {
    throw new HttpError(400, "invalid_model", 'Field "model" must be a non-empty string');
  }
  if (typeof obj.prompt !== "string" || !obj.prompt.trim()) {
    throw new HttpError(400, "invalid_prompt", 'Field "prompt" must be a non-empty string');
  }
  if (obj.conversationId !== void 0 && obj.conversationId !== null && typeof obj.conversationId !== "string") {
    throw new HttpError(
      400,
      "invalid_conversation_id",
      'Field "conversationId" must be a string or null'
    );
  }
  if (obj.title !== void 0 && typeof obj.title !== "string") {
    throw new HttpError(400, "invalid_title", 'Field "title" must be a string');
  }
  return {
    conversationId: typeof obj.conversationId === "string" ? obj.conversationId : null,
    title: typeof obj.title === "string" ? obj.title : void 0,
    model: obj.model.trim(),
    prompt: obj.prompt
  };
}
function parseCompactRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_request", "Request body must be a JSON object");
  }
  const obj = body;
  if (typeof obj.conversationId !== "string" || !obj.conversationId.trim()) {
    throw new HttpError(
      400,
      "invalid_conversation_id",
      'Field "conversationId" must be a non-empty string'
    );
  }
  return { conversationId: obj.conversationId.trim() };
}
function generateBridgeToken() {
  return crypto.randomBytes(32).toString("hex");
}
async function writeBridgeFileAtomic(dataDir, info) {
  await fs2.mkdir(dataDir, { recursive: true });
  const targetPath = path2.join(dataDir, "bridge.json");
  const tmpPath = path2.join(
    dataDir,
    `bridge.json.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );
  const content = JSON.stringify(info, null, 2);
  await fs2.writeFile(tmpPath, content, { encoding: "utf8", mode: 384 });
  await fs2.rename(tmpPath, targetPath);
  try {
    await fs2.chmod(targetPath, 384);
  } catch {
  }
  return targetPath;
}
async function removeBridgeFileIfOwned(dataDir, expectedPid) {
  const targetPath = path2.join(dataDir, "bridge.json");
  try {
    const raw = await fs2.readFile(targetPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed.pid === expectedPid) {
      await fs2.unlink(targetPath);
    }
  } catch (err) {
    const code = err?.code;
    if (code !== "ENOENT") {
    }
  }
}
var BridgeServer = class {
  token;
  runner;
  sessionManager;
  host;
  requestedPort;
  startedAt;
  startedAtMs;
  server;
  constructor(options) {
    this.token = options.token;
    this.runner = options.runner;
    this.sessionManager = options.sessionManager;
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.startedAt = options.startedAt ?? (/* @__PURE__ */ new Date()).toISOString();
    this.startedAtMs = Date.now();
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }
  async start() {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.requestedPort, this.host);
    });
    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Bridge server failed to bind a TCP port");
    }
    return { port: address.port, host: this.host };
  }
  async close() {
    if (!this.server.listening) return;
    await new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }
  async handleRequest(req, res) {
    if (!verifyBearerToken(req.headers.authorization, this.token)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    const method = req.method ?? "GET";
    let pathname = "/";
    try {
      const parsedUrl = new URL(req.url ?? "/", `http://${this.host}`);
      pathname = parsedUrl.pathname;
    } catch {
      sendJson(res, 400, { error: "invalid_url" });
      return;
    }
    try {
      if (pathname === SIDECAR_ENDPOINTS.health) {
        if (method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const health = {
          ok: true,
          pid: process.pid,
          startedAt: this.startedAt,
          agentapiAvailable: this.runner.isAvailable(),
          agentapiPath: this.runner.getExecutablePath(),
          activeJobCount: this.sessionManager.getActiveJobCount(),
          uptimeMs: Math.max(0, Date.now() - this.startedAtMs)
        };
        sendJson(res, 200, health);
        return;
      }
      if (pathname === SIDECAR_ENDPOINTS.sessionAsk) {
        if (method !== "POST") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const askReq = parseAskRequest(await readJsonBody(req));
        const created = this.sessionManager.enqueueAsk(askReq);
        sendJson(res, 202, created);
        return;
      }
      if (pathname === SIDECAR_ENDPOINTS.sessionCompact) {
        if (method !== "POST") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const compactReq = parseCompactRequest(await readJsonBody(req));
        const created = this.sessionManager.enqueueCompact(compactReq);
        sendJson(res, 202, created);
        return;
      }
      const cancelMatch = pathname.match(/^\/jobs\/([^/]+)\/cancel$/);
      if (cancelMatch) {
        if (method !== "POST") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const jobId = safeDecodeSegment(cancelMatch[1]);
        const cancelled = this.sessionManager.cancelJob(jobId);
        if (!cancelled) {
          sendJson(res, 404, { error: "job_not_found" });
          return;
        }
        sendJson(res, 200, cancelled);
        return;
      }
      const jobMatch = pathname.match(/^\/jobs\/([^/]+)$/);
      if (jobMatch) {
        if (method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }
        const jobId = safeDecodeSegment(jobMatch[1]);
        const job = this.sessionManager.getJob(jobId);
        if (!job) {
          sendJson(res, 404, { error: "job_not_found" });
          return;
        }
        sendJson(res, 200, job);
        return;
      }
      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: "internal_error", message });
    }
  }
};

// src/sidecar/session-manager.ts
import crypto2 from "node:crypto";
var ACTIVE_STATES = /* @__PURE__ */ new Set([
  "queued",
  "draining_previous",
  "compacting",
  "running"
]);
function delay(ms, signal) {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
var SessionManager = class {
  runner;
  transcriptReader;
  fetchFn;
  lsAddress;
  csrfToken;
  pollIntervalMs;
  idleGraceMs;
  compactIdleGraceMs;
  compactFallbackWaitMs;
  fullFlushGraceMs;
  jobTimeoutMs;
  maxRetainedFinishedJobs;
  nowFn;
  logger;
  jobs = /* @__PURE__ */ new Map();
  lanes = /* @__PURE__ */ new Map();
  abortController = new AbortController();
  shutdownRequested = false;
  constructor(options) {
    this.runner = options.runner;
    this.transcriptReader = options.transcriptReader;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.lsAddress = options.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS;
    this.csrfToken = options.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN;
    this.pollIntervalMs = options.pollIntervalMs ?? 600;
    this.idleGraceMs = options.idleGraceMs ?? 1500;
    this.compactIdleGraceMs = options.compactIdleGraceMs ?? 1200;
    this.compactFallbackWaitMs = options.compactFallbackWaitMs ?? 1500;
    this.fullFlushGraceMs = options.fullFlushGraceMs ?? 2e3;
    this.jobTimeoutMs = options.jobTimeoutMs ?? 10 * 60 * 1e3;
    this.maxRetainedFinishedJobs = options.maxRetainedFinishedJobs ?? 500;
    this.nowFn = options.nowFn ?? Date.now;
    this.logger = options.logger ?? ((msg) => console.error(`[sidecar] ${msg}`));
  }
  getActiveJobCount() {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (ACTIVE_STATES.has(job.status)) count += 1;
    }
    return count;
  }
  enqueueAsk(req) {
    const jobId = crypto2.randomUUID();
    const convId = req.conversationId?.trim() || null;
    const laneKey = convId ? `conv:${convId}` : `new:${jobId}`;
    const job = {
      jobId,
      kind: "ask",
      conversationId: convId,
      laneKey,
      title: req.title,
      model: req.model,
      prompt: req.prompt,
      status: "running",
      cancelled: false,
      createdAtMs: this.nowFn(),
      baselineStepIndex: -1
    };
    const lane = this.getOrCreateLane(laneKey);
    const initialStatus = this.classifyEnqueueStatus(lane, "running");
    job.status = initialStatus;
    if (initialStatus === "draining_previous") {
      job.queueNote = "\u7B49\u5F85\u4E0A\u4E00\u8F6E\u540E\u53F0\u6536\u5C3E\u2026";
    }
    this.jobs.set(jobId, job);
    lane.queue.push(job);
    this.pumpLane(lane);
    const response = {
      jobId: job.jobId,
      conversationId: job.conversationId,
      status: initialStatus
    };
    if (job.queueNote) response.queueNote = job.queueNote;
    return response;
  }
  enqueueCompact(req) {
    const convId = req.conversationId.trim();
    const jobId = crypto2.randomUUID();
    const laneKey = `conv:${convId}`;
    const job = {
      jobId,
      kind: "compact",
      conversationId: convId,
      laneKey,
      status: "compacting",
      cancelled: false,
      createdAtMs: this.nowFn(),
      baselineStepIndex: -1
    };
    const lane = this.getOrCreateLane(laneKey);
    const initialStatus = this.classifyEnqueueStatus(lane, "compacting");
    job.status = initialStatus;
    if (initialStatus === "draining_previous") {
      job.queueNote = "\u7B49\u5F85\u4E0A\u4E00\u8F6E\u540E\u53F0\u6536\u5C3E\u2026";
    }
    this.jobs.set(jobId, job);
    lane.queue.push(job);
    this.pumpLane(lane);
    return {
      jobId: job.jobId,
      conversationId: convId,
      status: initialStatus
    };
  }
  getJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    let effectiveStatus = job.status;
    let effectiveQueueNote = job.queueNote;
    if (!job.cancelled && (job.status === "queued" || job.status === "draining_previous")) {
      const lane = job.laneKey ? this.lanes.get(job.laneKey) : void 0;
      if (lane?.runningJob?.cancelled) {
        effectiveStatus = "draining_previous";
        effectiveQueueNote = "\u7B49\u5F85\u4E0A\u4E00\u8F6E\u540E\u53F0\u6536\u5C3E\u2026";
      }
    }
    const endMs = job.finishedAtMs ?? this.nowFn();
    const response = {
      jobId: job.jobId,
      conversationId: job.conversationId,
      kind: job.kind,
      status: effectiveStatus,
      elapsedMs: Math.max(0, endMs - job.createdAtMs)
    };
    if (!job.cancelled) {
      if (job.content !== void 0) response.content = job.content;
      if (job.modelUsed !== void 0) response.modelUsed = job.modelUsed;
      if (job.stepIndex !== void 0) response.stepIndex = job.stepIndex;
      if (job.error !== void 0) response.error = job.error;
      if (job.compactWarning !== void 0) response.compactWarning = job.compactWarning;
      if (effectiveQueueNote !== void 0) response.queueNote = effectiveQueueNote;
    }
    return response;
  }
  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const lane = job.laneKey ? this.lanes.get(job.laneKey) : void 0;
    const isRunningOnLane = lane?.runningJob?.jobId === job.jobId;
    if (ACTIVE_STATES.has(job.status)) {
      job.cancelled = true;
      job.status = "cancelled";
      job.finishedAtMs = this.nowFn();
      job.content = void 0;
      job.modelUsed = void 0;
      job.stepIndex = void 0;
      job.error = void 0;
      job.compactWarning = void 0;
      job.queueNote = void 0;
      if (isRunningOnLane && lane) {
        for (const waiting of lane.queue) {
          if (!waiting.cancelled) {
            waiting.status = "draining_previous";
            waiting.queueNote = "\u7B49\u5F85\u4E0A\u4E00\u8F6E\u540E\u53F0\u6536\u5C3E\u2026";
          }
        }
      }
    }
    return {
      jobId: job.jobId,
      status: "cancelled",
      draining: isRunningOnLane
    };
  }
  async shutdown() {
    this.shutdownRequested = true;
    this.abortController.abort();
  }
  getOrCreateLane(laneKey) {
    let lane = this.lanes.get(laneKey);
    if (!lane) {
      lane = { key: laneKey, runningJob: null, queue: [], pumping: false };
      this.lanes.set(laneKey, lane);
    }
    return lane;
  }
  classifyEnqueueStatus(lane, idleStatus) {
    if (lane.runningJob) {
      return lane.runningJob.cancelled ? "draining_previous" : "queued";
    }
    if (lane.queue.length > 0) {
      return "queued";
    }
    return idleStatus;
  }
  pruneFinishedJobs() {
    if (this.jobs.size <= this.maxRetainedFinishedJobs) return;
    const finished = [];
    for (const job of this.jobs.values()) {
      if (!ACTIVE_STATES.has(job.status)) finished.push(job);
    }
    finished.sort((a, b) => (a.finishedAtMs ?? a.createdAtMs) - (b.finishedAtMs ?? b.createdAtMs));
    const excess = this.jobs.size - this.maxRetainedFinishedJobs;
    for (let i = 0; i < excess && i < finished.length; i += 1) {
      this.jobs.delete(finished[i].jobId);
    }
  }
  pumpLane(lane) {
    if (lane.pumping || lane.runningJob) return;
    lane.pumping = true;
    void (async () => {
      try {
        while (!this.shutdownRequested && lane.queue.length > 0) {
          const job = lane.queue.shift();
          if (job.cancelled) {
            continue;
          }
          lane.runningJob = job;
          job.queueNote = void 0;
          try {
            if (job.kind === "ask") {
              await this.executeAskJob(job, lane);
            } else {
              await this.executeCompactJob(job);
            }
          } catch (err) {
            if (!job.cancelled) {
              if (job.kind === "compact") {
                job.status = "done";
                job.compactWarning = `\u81EA\u52A8 /compact \u5931\u8D25\uFF0C\u5DF2\u5B89\u5168\u4FDD\u7559\u5E76\u7EE7\u7EED\u4F7F\u7528\u5F53\u524D\u6C38\u4E45\u4F1A\u8BDD\uFF1A${errorMessage(err)}`;
              } else {
                job.status = "error";
                job.error = errorMessage(err);
              }
              job.finishedAtMs = this.nowFn();
            }
          } finally {
            if (lane.runningJob?.jobId === job.jobId) {
              lane.runningJob = null;
            }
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
  bindJobToConversationLane(job, convId, originalLane) {
    const convLaneKey = `conv:${convId}`;
    if (originalLane.key === convLaneKey) return;
    const convLane = this.getOrCreateLane(convLaneKey);
    if (!convLane.runningJob) {
      convLane.runningJob = job;
      job.laneKey = convLaneKey;
    }
  }
  async executeAskJob(job, lane) {
    job.status = "running";
    let convId = job.conversationId;
    if (!convId) {
      job.baselineStepIndex = -1;
      const created = await this.runner.newConversation({
        model: job.model,
        title: job.title,
        prompt: job.prompt ?? ""
      });
      convId = created.conversationId;
      job.conversationId = convId;
      this.bindJobToConversationLane(job, convId, lane);
    } else {
      job.baselineStepIndex = await this.transcriptReader.getBaselineStepIndex(convId);
      await this.runner.sendMessage({
        conversationId: convId,
        asUser: true,
        model: job.model,
        content: job.prompt ?? ""
      });
    }
    const turnStartMs = this.nowFn();
    await this.waitForAskCompletion(job, convId, turnStartMs);
  }
  async executeCompactJob(job) {
    const convId = job.conversationId;
    job.status = "compacting";
    job.baselineStepIndex = await this.transcriptReader.getBaselineStepIndex(convId);
    try {
      await this.runner.compact(convId);
    } catch (err) {
      const msg = errorMessage(err);
      this.logger(`compact degraded safely for ${convId}: ${msg}`);
      if (!job.cancelled) {
        job.status = "done";
        job.compactWarning = `\u5F53\u524D Antigravity \u7248\u672C\u6682\u4E0D\u652F\u6301 /compact\uFF0C\u5DF2\u4FDD\u7559\u5F53\u524D\u6C38\u4E45\u4F1A\u8BDD\uFF1A${msg}`;
        job.finishedAtMs = this.nowFn();
      }
      return;
    }
    const turnStartMs = this.nowFn();
    await this.waitForCompactCompletion(job, convId, turnStartMs);
  }
  async queryRunState(conversationId) {
    if (!this.lsAddress || !this.csrfToken) {
      return null;
    }
    const baseUrl = /^https?:\/\//i.test(this.lsAddress) ? this.lsAddress.replace(/\/$/, "") : `http://${this.lsAddress}`;
    const url = `${baseUrl}/product.v1.ConversationService/GetConversation`;
    try {
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": this.csrfToken
        },
        body: JSON.stringify({ conversationId }),
        signal: this.abortController.signal
      });
      if (!res.ok) return null;
      const body = await res.json();
      const runState = body?.state?.runState ?? body?.conversation?.state?.runState;
      return typeof runState === "string" ? runState : null;
    } catch {
      return null;
    }
  }
  async waitForAskCompletion(job, conversationId, turnStartMs) {
    let sawRunning = false;
    let firstIdleAfterDoneMs = null;
    while (!this.shutdownRequested) {
      const now = this.nowFn();
      const elapsedTurnMs = now - turnStartMs;
      if (elapsedTurnMs > this.jobTimeoutMs) {
        if (!job.cancelled) {
          job.status = "error";
          job.error = `Turn timed out after ${this.jobTimeoutMs}ms`;
          job.finishedAtMs = now;
        }
        return;
      }
      const [runState, progress, finalResp] = await Promise.all([
        this.queryRunState(conversationId),
        this.transcriptReader.inspectProgress(conversationId, job.baselineStepIndex),
        this.transcriptReader.extractFinalResponse(conversationId, job.baselineStepIndex, {
          allowTruncatedFallback: false
        })
      ]);
      if (runState === "RUN_STATE_RUNNING" || runState === "RUN_STATE_CANCELLING") {
        sawRunning = true;
        firstIdleAfterDoneMs = null;
      }
      const isPrimaryIdle = runState === "RUN_STATE_IDLE";
      const primaryAvailable = runState !== null;
      if (primaryAvailable) {
        if (isPrimaryIdle) {
          const turnLooksFinished = sawRunning || finalResp !== null || progress.hasNewSteps || elapsedTurnMs >= this.idleGraceMs;
          if (turnLooksFinished) {
            if (finalResp) {
              if (!job.cancelled) {
                job.status = "done";
                job.content = finalResp.content;
                job.stepIndex = finalResp.stepIndex;
                if (finalResp.model) job.modelUsed = finalResp.model;
                job.finishedAtMs = now;
              }
              return;
            }
            if (firstIdleAfterDoneMs === null) {
              firstIdleAfterDoneMs = now;
            }
            if (now - firstIdleAfterDoneMs >= this.fullFlushGraceMs) {
              if (!job.cancelled) {
                if (progress.errorMessage) {
                  job.status = "error";
                  job.error = progress.errorMessage;
                } else {
                  job.status = "error";
                  job.error = "Conversation returned IDLE without a final PLANNER_RESPONSE content";
                }
                job.finishedAtMs = now;
              }
              return;
            }
          }
        }
      } else {
        if (finalResp && !progress.hasRunningStep) {
          if (!job.cancelled) {
            job.status = "done";
            job.content = finalResp.content;
            job.stepIndex = finalResp.stepIndex;
            if (finalResp.model) job.modelUsed = finalResp.model;
            job.finishedAtMs = now;
          }
          return;
        }
        if (progress.errorMessage && !progress.hasRunningStep) {
          if (!job.cancelled) {
            job.status = "error";
            job.error = progress.errorMessage;
            job.finishedAtMs = now;
          }
          return;
        }
      }
      await delay(this.pollIntervalMs, this.abortController.signal);
    }
  }
  async waitForCompactCompletion(job, conversationId, turnStartMs) {
    let sawRunning = false;
    while (!this.shutdownRequested) {
      const now = this.nowFn();
      const elapsedTurnMs = now - turnStartMs;
      if (elapsedTurnMs > this.jobTimeoutMs) {
        if (!job.cancelled) {
          job.status = "done";
          job.compactWarning = `\u81EA\u52A8 /compact \u8D85\u65F6\uFF0C\u5DF2\u4FDD\u7559\u5F53\u524D\u6C38\u4E45\u4F1A\u8BDD\u7EE7\u7EED\u5199\u4F5C\u3002`;
          job.finishedAtMs = now;
        }
        return;
      }
      const [runState, progress] = await Promise.all([
        this.queryRunState(conversationId),
        this.transcriptReader.inspectProgress(conversationId, job.baselineStepIndex)
      ]);
      if (runState === "RUN_STATE_RUNNING" || runState === "RUN_STATE_CANCELLING") {
        sawRunning = true;
      }
      const primaryAvailable = runState !== null;
      if (primaryAvailable) {
        if (runState === "RUN_STATE_IDLE" && (sawRunning || progress.hasNewSteps || elapsedTurnMs >= this.compactIdleGraceMs)) {
          if (!job.cancelled) {
            job.status = "done";
            if (progress.errorMessage) {
              job.compactWarning = `/compact \u8FD4\u56DE\u5F02\u5E38\uFF0C\u5DF2\u5B89\u5168\u4FDD\u7559\u5F53\u524D\u6C38\u4E45\u4F1A\u8BDD\uFF1A${progress.errorMessage}`;
            }
            job.finishedAtMs = now;
          }
          return;
        }
      } else {
        const settledInTranscript = progress.hasDoneStepAfterBaseline && !progress.hasRunningStep;
        if (settledInTranscript || elapsedTurnMs >= this.compactFallbackWaitMs) {
          if (!job.cancelled) {
            job.status = "done";
            if (progress.errorMessage) {
              job.compactWarning = `/compact \u8FD4\u56DE\u5F02\u5E38\uFF0C\u5DF2\u5B89\u5168\u4FDD\u7559\u5F53\u524D\u6C38\u4E45\u4F1A\u8BDD\uFF1A${progress.errorMessage}`;
            }
            job.finishedAtMs = now;
          }
          return;
        }
      }
      await delay(this.pollIntervalMs, this.abortController.signal);
    }
  }
};

// src/sidecar/transcript-reader.ts
import fs3 from "node:fs/promises";
import os2 from "node:os";
import path3 from "node:path";
var VALID_CONVERSATION_ID_RE = /^[A-Za-z0-9._-]+$/;
function resolveDefaultBrainDir(env = process.env) {
  const appDataDir = env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (appDataDir) {
    return path3.join(appDataDir, "brain");
  }
  const homeDir = process.platform === "win32" ? env.USERPROFILE || os2.homedir() : os2.homedir();
  return path3.join(homeDir, ".gemini", "antigravity", "brain");
}
function assertValidConversationId(conversationId) {
  if (!conversationId || conversationId === "." || conversationId === ".." || conversationId.includes("..") || !VALID_CONVERSATION_ID_RE.test(conversationId)) {
    throw new Error(`Invalid conversationId for transcript path: ${conversationId}`);
  }
}
function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}
function isContentTruncated(entry) {
  return Array.isArray(entry.truncated_fields) && entry.truncated_fields.some((field) => field === "content");
}
function hasToolCalls(entry) {
  return Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
}
async function readJsonlEntries(filePath) {
  let raw;
  try {
    raw = await fs3.readFile(filePath, "utf8");
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT") return [];
    throw err;
  }
  const entries = [];
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        entries.push(parsed);
      }
    } catch {
    }
  }
  return entries;
}
var TranscriptReader = class {
  brainDir;
  constructor(options = {}) {
    this.brainDir = options.brainDir ?? resolveDefaultBrainDir();
  }
  getTranscriptPaths(conversationId) {
    assertValidConversationId(conversationId);
    const logsDir = path3.join(this.brainDir, conversationId, ".system_generated", "logs");
    return {
      transcriptPath: path3.join(logsDir, "transcript.jsonl"),
      transcriptFullPath: path3.join(logsDir, "transcript_full.jsonl")
    };
  }
  async getBaselineStepIndex(conversationId) {
    const { transcriptPath } = this.getTranscriptPaths(conversationId);
    const entries = await readJsonlEntries(transcriptPath);
    let maxStep = -1;
    for (const entry of entries) {
      if (typeof entry.step_index === "number" && Number.isFinite(entry.step_index)) {
        if (entry.step_index > maxStep) {
          maxStep = entry.step_index;
        }
      }
    }
    return maxStep;
  }
  async inspectProgress(conversationId, baselineStepIndex) {
    const { transcriptPath } = this.getTranscriptPaths(conversationId);
    const entries = await readJsonlEntries(transcriptPath);
    let maxStepIndex = -1;
    let hasNewSteps = false;
    let hasRunningStep = false;
    let hasDoneStepAfterBaseline = false;
    let errorMessage2;
    for (const entry of entries) {
      const stepIndex = typeof entry.step_index === "number" && Number.isFinite(entry.step_index) ? entry.step_index : -1;
      if (stepIndex > maxStepIndex) {
        maxStepIndex = stepIndex;
      }
      if (stepIndex <= baselineStepIndex) continue;
      hasNewSteps = true;
      const status = typeof entry.status === "string" ? entry.status : "";
      const type = typeof entry.type === "string" ? entry.type : "";
      if (status === "RUNNING" || status === "PENDING" || status === "IN_PROGRESS") {
        hasRunningStep = true;
      }
      if (status === "DONE") {
        hasDoneStepAfterBaseline = true;
      }
      if (status === "ERROR" || type === "ERROR_MESSAGE") {
        if (isNonEmptyString(entry.error)) {
          errorMessage2 = entry.error;
        } else if (isNonEmptyString(entry.content)) {
          errorMessage2 = entry.content;
        } else {
          errorMessage2 = `Conversation step ${stepIndex} reported an error`;
        }
      }
    }
    return {
      maxStepIndex,
      hasNewSteps,
      hasRunningStep,
      hasDoneStepAfterBaseline,
      errorMessage: errorMessage2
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
  async extractFinalResponse(conversationId, baselineStepIndex, options = {}) {
    const { transcriptPath, transcriptFullPath } = this.getTranscriptPaths(conversationId);
    const entries = await readJsonlEntries(transcriptPath);
    let candidate = null;
    let candidateStepIndex = -1;
    for (const entry of entries) {
      if (typeof entry.step_index !== "number" || !Number.isFinite(entry.step_index)) {
        continue;
      }
      if (entry.step_index <= baselineStepIndex) continue;
      if (entry.type !== "PLANNER_RESPONSE") continue;
      if (entry.status !== "DONE") continue;
      if (hasToolCalls(entry)) continue;
      const truncated = isContentTruncated(entry);
      if (!truncated && !isNonEmptyString(entry.content)) continue;
      if (entry.step_index >= candidateStepIndex) {
        candidate = entry;
        candidateStepIndex = entry.step_index;
      }
    }
    if (!candidate) return null;
    const modelBase = isNonEmptyString(candidate.model) ? candidate.model : void 0;
    const createdAtBase = isNonEmptyString(candidate.created_at) ? candidate.created_at : void 0;
    if (isContentTruncated(candidate)) {
      const fullEntries = await readJsonlEntries(transcriptFullPath);
      const matchingFull = fullEntries.find(
        (item) => item.step_index === candidateStepIndex && isNonEmptyString(item.content)
      );
      if (matchingFull && isNonEmptyString(matchingFull.content)) {
        const result2 = {
          stepIndex: candidateStepIndex,
          content: matchingFull.content,
          resolvedFromFull: true
        };
        const fullModel = isNonEmptyString(matchingFull.model) ? matchingFull.model : modelBase;
        const fullCreatedAt = isNonEmptyString(matchingFull.created_at) ? matchingFull.created_at : createdAtBase;
        if (fullModel) result2.model = fullModel;
        if (fullCreatedAt) result2.createdAt = fullCreatedAt;
        return result2;
      }
      if (!options.allowTruncatedFallback || !isNonEmptyString(candidate.content)) {
        return null;
      }
    }
    if (!isNonEmptyString(candidate.content)) {
      return null;
    }
    const result = {
      stepIndex: candidateStepIndex,
      content: candidate.content,
      resolvedFromFull: false
    };
    if (modelBase) result.model = modelBase;
    if (createdAtBase) result.createdAt = createdAtBase;
    return result;
  }
};

// src/sidecar/index.ts
function parseDataDirArg(argv, env = process.env) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length).trim();
      if (value) return path4.resolve(value);
    } else if (arg === "--data-dir" && i + 1 < argv.length) {
      const value = argv[i + 1].trim();
      if (value) return path4.resolve(value);
    }
  }
  const fallback = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim() || env.PLUGIN_DATA?.trim();
  return fallback ? path4.resolve(fallback) : null;
}
async function startSidecar(argv = process.argv.slice(2)) {
  const dataDir = parseDataDirArg(argv, process.env);
  if (!dataDir) {
    console.error(
      "[sidecar] Missing --data-dir=<path> (and no ANTIGRAVITY_EXECUTABLE_DATA_DIR / PLUGIN_DATA env var)"
    );
    process.exit(1);
  }
  const token = generateBridgeToken();
  const startedAt = (/* @__PURE__ */ new Date()).toISOString();
  const runner = new SpawnAgentApiRunner();
  const transcriptReader = new TranscriptReader();
  const sessionManager = new SessionManager({
    runner,
    transcriptReader
  });
  const server = new BridgeServer({
    token,
    runner,
    sessionManager,
    host: "127.0.0.1",
    port: 0,
    startedAt
  });
  const { port } = await server.start();
  const bridgeInfo = {
    port,
    token,
    pid: process.pid,
    startedAt
  };
  await writeBridgeFileAtomic(dataDir, bridgeInfo);
  console.error(
    `[sidecar] Bridge listening on http://127.0.0.1:${port} (pid=${process.pid}, agentapi=${runner.isAvailable()})`
  );
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`[sidecar] Received ${signal}, shutting down cleanly...`);
    try {
      await sessionManager.shutdown();
      await server.close();
      await removeBridgeFileIfOwned(dataDir, process.pid);
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
}
function isDirectEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path4.resolve(entry) === path4.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isDirectEntry()) {
  startSidecar().catch((err) => {
    console.error("[sidecar] Fatal startup error:", err);
    process.exit(1);
  });
}
export {
  parseDataDirArg,
  startSidecar
};
