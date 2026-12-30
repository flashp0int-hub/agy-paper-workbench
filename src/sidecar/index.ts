import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BridgeFileInfo } from '../shared/types';
import { SpawnAgentApiRunner } from './agentapi-runner';
import {
  BridgeServer,
  generateBridgeToken,
  removeBridgeFileIfOwned,
  writeBridgeFileAtomic,
} from './bridge-server';
import { SessionManager } from './session-manager';
import { TranscriptReader } from './transcript-reader';

export function parseDataDirArg(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      if (value) return path.resolve(value);
    } else if (arg === '--data-dir' && i + 1 < argv.length) {
      const value = argv[i + 1].trim();
      if (value) return path.resolve(value);
    }
  }

  const fallback = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim() || env.PLUGIN_DATA?.trim();
  return fallback ? path.resolve(fallback) : null;
}

export async function startSidecar(argv: string[] = process.argv.slice(2)): Promise<void> {
  const dataDir = parseDataDirArg(argv, process.env);
  if (!dataDir) {
    console.error(
      '[sidecar] Missing --data-dir=<path> (and no ANTIGRAVITY_EXECUTABLE_DATA_DIR / PLUGIN_DATA env var)',
    );
    process.exit(1);
  }

  const token = generateBridgeToken();
  const startedAt = new Date().toISOString();
  const runner = new SpawnAgentApiRunner();
  const transcriptReader = new TranscriptReader();
  const sessionManager = new SessionManager({
    runner,
    transcriptReader,
  });

  const server = new BridgeServer({
    token,
    runner,
    sessionManager,
    host: '127.0.0.1',
    port: 0,
    startedAt,
  });

  const { port } = await server.start();
  const bridgeInfo: BridgeFileInfo = {
    port,
    token,
    pid: process.pid,
    startedAt,
  };
  await writeBridgeFileAtomic(dataDir, bridgeInfo);

  console.error(
    `[sidecar] Bridge listening on http://127.0.0.1:${port} (pid=${process.pid}, agentapi=${runner.isAvailable()})`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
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

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  startSidecar().catch((err) => {
    console.error('[sidecar] Fatal startup error:', err);
    process.exit(1);
  });
}
