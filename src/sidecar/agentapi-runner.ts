import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface NewConversationParams {
  model?: string;
  title?: string;
  profile?: string;
  prompt: string;
}

export interface NewConversationResult {
  conversationId: string;
  rawOutput: string;
}

export interface SendMessageParams {
  conversationId: string;
  content: string;
  asUser?: boolean;
  model?: string;
  title?: string;
}

export interface SendMessageResult {
  rawOutput: string;
}

export interface AgentApiRunner {
  isAvailable(): boolean;
  getExecutablePath(): string | null;
  newConversation(params: NewConversationParams): Promise<NewConversationResult>;
  sendMessage(params: SendMessageParams): Promise<SendMessageResult>;
  compact(conversationId: string): Promise<SendMessageResult>;
  getConversationMetadata(conversationId: string): Promise<Record<string, unknown>>;
}

export interface ResolvedAgentApiCommand {
  /** Human-readable path to the discovered `agentapi` wrapper or executable. */
  displayPath: string;
  /** Command actually passed to `spawn`. */
  command: string;
  /** Prefix args prepended before `agentapi` subcommand args. */
  prefixArgs: string[];
  /** Whether invocation must go through `cmd.exe` (Windows non-shim `.bat`/`.cmd`). */
  viaCmdShell: boolean;
}

export interface DiscoverAgentApiOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  executablePath?: string;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface AgentApiRunnerOptions extends DiscoverAgentApiOptions {
  timeoutMs?: number;
}

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  if (!isExistingFile(filePath)) return false;
  if (platform === 'win32') return true;
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves simple Windows `.bat` / `.cmd` shims directly to their underlying
 * executable so multiline UTF-8 Chinese prompts bypass `cmd.exe` escaping.
 */
function resolveWindowsBatchShim(batPath: string): ResolvedAgentApiCommand | null {
  let content: string;
  try {
    const stat = fs.statSync(batPath);
    if (stat.size > 8192) return null;
    content = fs.readFileSync(batPath, 'utf8');
  } catch {
    return null;
  }

  // Real Antigravity shim:
  //   @echo off
  //   "C:\...\language_server.exe" agentapi %*
  const agentapiMatch = content.match(
    /^\s*(?:@echo\s+off\s*[\r\n]+)?\s*@?"([^"\r\n]+)"\s+agentapi\s+%\*\s*$/i,
  );
  if (agentapiMatch && isExistingFile(agentapiMatch[1])) {
    return {
      displayPath: batPath,
      command: agentapiMatch[1],
      prefixArgs: ['agentapi'],
      viaCmdShell: false,
    };
  }

  // Common test/mock shim:
  //   @echo off
  //   node "C:\...\mock-agentapi.mjs" %*
  const nodeShimMatch = content.match(
    /^\s*(?:@echo\s+off\s*[\r\n]+)?\s*@?node(?:\.exe)?\s+"([^"\r\n]+)"\s+%\*\s*$/i,
  );
  if (nodeShimMatch && isExistingFile(nodeShimMatch[1])) {
    return {
      displayPath: batPath,
      command: process.execPath,
      prefixArgs: [nodeShimMatch[1]],
      viaCmdShell: false,
    };
  }

  return null;
}

function finalizeCandidate(
  candidatePath: string,
  platform: NodeJS.Platform,
  prefixArgs: string[] = [],
): ResolvedAgentApiCommand {
  if (platform === 'win32' && /\.(bat|cmd)$/i.test(candidatePath)) {
    const resolvedShim = resolveWindowsBatchShim(candidatePath);
    if (resolvedShim) return resolvedShim;
    return {
      displayPath: candidatePath,
      command: candidatePath,
      prefixArgs,
      viaCmdShell: true,
    };
  }

  return {
    displayPath: candidatePath,
    command: candidatePath,
    prefixArgs,
    viaCmdShell: false,
  };
}

/**
 * Discovers the `agentapi` CLI across PATH, Windows `%USERPROFILE%\.gemini\antigravity\bin\agentapi.bat`,
 * macOS/Linux `~/.gemini/antigravity/bin/agentapi`, and `ANTIGRAVITY_AGENTAPI_EXE`.
 */
export function discoverAgentApiCommand(
  options: DiscoverAgentApiOptions = {},
): ResolvedAgentApiCommand | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? (platform === 'win32' ? env.USERPROFILE || os.homedir() : os.homedir());

  if (options.executablePath) {
    if (isExistingFile(options.executablePath)) {
      return finalizeCandidate(options.executablePath, platform);
    }
    return null;
  }

  // 1. Check PATH for `agentapi`
  const pathValue = env.PATH ?? env.Path ?? '';
  const pathDirs = pathValue.split(path.delimiter).filter(Boolean);
  const pathNames =
    platform === 'win32'
      ? ['agentapi.exe', 'agentapi.bat', 'agentapi.cmd', 'agentapi']
      : ['agentapi'];

  for (const dir of pathDirs) {
    for (const name of pathNames) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate, platform)) {
        return finalizeCandidate(candidate, platform);
      }
    }
  }

  // 2. Check platform-standard Antigravity bin directory
  if (platform === 'win32') {
    const winDefault = path.join(homeDir, '.gemini', 'antigravity', 'bin', 'agentapi.bat');
    if (isExistingFile(winDefault)) {
      return finalizeCandidate(winDefault, platform);
    }
  } else {
    const posixDefault = path.join(homeDir, '.gemini', 'antigravity', 'bin', 'agentapi');
    if (isExecutableFile(posixDefault, platform)) {
      return finalizeCandidate(posixDefault, platform);
    }
  }

  // 3. Fallback to `ANTIGRAVITY_AGENTAPI_EXE` (`language_server` binary taking `agentapi` subcommand)
  if (env.ANTIGRAVITY_AGENTAPI_EXE && isExistingFile(env.ANTIGRAVITY_AGENTAPI_EXE)) {
    return {
      displayPath: env.ANTIGRAVITY_AGENTAPI_EXE,
      command: env.ANTIGRAVITY_AGENTAPI_EXE,
      prefixArgs: ['agentapi'],
      viaCmdShell: false,
    };
  }

  return null;
}

function quoteCmdArg(arg: string): string {
  const sanitized = arg.replace(/\r?\n/g, ' ');
  if (sanitized.length === 0) return '""';
  if (!/[\s"&|<>^()]/.test(sanitized)) return sanitized;
  return `"${sanitized.replace(/"/g, '""')}"`;
}

function runProcess(
  resolved: ResolvedAgentApiCommand,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const fullArgs = [...resolved.prefixArgs, ...args];
    const spawnCmd = resolved.viaCmdShell ? env.ComSpec || 'cmd.exe' : resolved.command;
    const spawnArgs = resolved.viaCmdShell
      ? ['/d', '/s', '/c', `"${[resolved.command, ...fullArgs].map(quoteCmdArg).join(' ')}"`]
      : fullArgs;

    const child = spawn(spawnCmd, spawnArgs, {
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: resolved.viaCmdShell,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill();
            reject(new Error(`agentapi timed out after ${timeoutMs}ms`));
          }, timeoutMs)
        : null;

    child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.once('error', (err) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });

    child.once('close', (exitCode) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode,
      });
    });
  });
}

function extractStringField(obj: unknown, paths: string[][]): string | null {
  for (const segments of paths) {
    let cursor: unknown = obj;
    for (const seg of segments) {
      if (!cursor || typeof cursor !== 'object') {
        cursor = undefined;
        break;
      }
      cursor = (cursor as Record<string, unknown>)[seg];
    }
    if (typeof cursor === 'string' && cursor.trim().length > 0) {
      return cursor.trim();
    }
  }
  return null;
}

export function parseConversationId(rawOutput: string): string | null {
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const extracted = extractStringField(parsed, [
      ['conversationId'],
      ['conversation_id'],
      ['id'],
      ['cascadeId'],
      ['response', 'conversationId'],
      ['response', 'conversation_id'],
      ['response', 'id'],
      ['response', 'conversation', 'id'],
      ['response', 'conversationMetadata', 'id'],
      ['conversation', 'id'],
      ['metadata', 'conversationId'],
    ]);
    if (extracted) return extracted;
  } catch {
    // Fall through to plain-text parsing.
  }

  const uuidMatch = trimmed.match(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
  );
  if (uuidMatch) return uuidMatch[0];

  const kvMatch = trimmed.match(/conversation[_ ]?id\s*[:=]\s*([A-Za-z0-9._:-]+)/i);
  if (kvMatch) return kvMatch[1];

  if (!trimmed.includes('\n') && /^[A-Za-z0-9._:-]{4,128}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export class SpawnAgentApiRunner implements AgentApiRunner {
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly resolved: ResolvedAgentApiCommand | null;

  constructor(options: AgentApiRunnerOptions = {}) {
    this.env = options.env ?? process.env;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.resolved = discoverAgentApiCommand(options);
  }

  isAvailable(): boolean {
    return this.resolved !== null;
  }

  getExecutablePath(): string | null {
    return this.resolved?.displayPath ?? null;
  }

  private async invoke(args: string[]): Promise<string> {
    if (!this.resolved) {
      throw new Error(
        'agentapi executable not found on PATH, ~/.gemini/antigravity/bin/, or ANTIGRAVITY_AGENTAPI_EXE',
      );
    }

    const result = await runProcess(this.resolved, args, this.env, this.timeoutMs);
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
      throw new Error(`agentapi ${args[0]} failed: ${detail}`);
    }
    return result.stdout;
  }

  async newConversation(params: NewConversationParams): Promise<NewConversationResult> {
    const args: string[] = ['new-conversation'];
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
        `Unable to parse conversationId from agentapi new-conversation output: ${rawOutput.slice(0, 300)}`,
      );
    }

    return { conversationId, rawOutput };
  }

  async sendMessage(params: SendMessageParams): Promise<SendMessageResult> {
    const asUser = params.asUser !== false;
    const args: string[] = ['send-message'];
    if (params.title?.trim()) {
      args.push(`--title=${params.title.trim()}`);
    }
    if (asUser) {
      args.push('--as-user');
      if (params.model?.trim()) {
        args.push(`--model=${params.model.trim()}`);
      }
    }
    args.push(params.conversationId, params.content);

    const rawOutput = await this.invoke(args);
    return { rawOutput };
  }

  async compact(conversationId: string): Promise<SendMessageResult> {
    const args = ['send-message', '--as-user', conversationId, '/compact'];
    const rawOutput = await this.invoke(args);
    return { rawOutput };
  }

  async getConversationMetadata(conversationId: string): Promise<Record<string, unknown>> {
    const rawOutput = await this.invoke(['get-conversation-metadata', conversationId]);
    try {
      const parsed = JSON.parse(rawOutput);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      throw new Error('response is not a JSON object');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON from agentapi get-conversation-metadata: ${msg}`);
    }
  }
}
