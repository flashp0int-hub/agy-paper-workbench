import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverAgentApiCommand,
  parseConversationId,
  SpawnAgentApiRunner,
} from '../../src/sidecar/agentapi-runner';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('agentapi-runner', () => {
  describe('parseConversationId', () => {
    it('extracts conversationId from JSON variants', () => {
      expect(parseConversationId('{"conversationId":"conv-abc-123"}')).toBe('conv-abc-123');
      expect(parseConversationId('{"response":{"conversationId":"conv-nested"}}')).toBe(
        'conv-nested',
      );
      expect(parseConversationId('{"response":{"conversation":{"id":"conv-deep"}}}')).toBe(
        'conv-deep',
      );
      expect(parseConversationId('{"cascadeId":"cascade-001"}')).toBe('cascade-001');
    });

    it('extracts UUID or key-value from plain text output', () => {
      expect(
        parseConversationId('Started conversation 123e4567-e89b-12d3-a456-426614174000 ok'),
      ).toBe('123e4567-e89b-12d3-a456-426614174000');
      expect(parseConversationId('conversation_id: paper-conv-42')).toBe('paper-conv-42');
      expect(parseConversationId('conv-plain-99\n')).toBe('conv-plain-99');
      expect(parseConversationId('   ')).toBeNull();
    });
  });

  describe('discoverAgentApiCommand', () => {
    it('finds agentapi on PATH first', async () => {
      const binDir = await makeTempDir('pw-agentapi-path-');
      const exeName = process.platform === 'win32' ? 'agentapi.exe' : 'agentapi';
      const exePath = path.join(binDir, exeName);
      await fs.writeFile(exePath, 'stub', { mode: 0o755 });

      const found = discoverAgentApiCommand({
        platform: process.platform,
        env: { PATH: binDir },
        homeDir: await makeTempDir('pw-empty-home-'),
      });
      expect(found).not.toBeNull();
      expect(found?.displayPath).toBe(exePath);
      expect(found?.viaCmdShell).toBe(false);
    });

    it('discovers Windows default agentapi.bat and resolves direct exe shim', async () => {
      if (process.platform !== 'win32') return;
      const home = await makeTempDir('pw-win-home-');
      const binDir = path.join(home, '.gemini', 'antigravity', 'bin');
      await fs.mkdir(binDir, { recursive: true });
      const fakeExe = path.join(home, 'language_server.exe');
      await fs.writeFile(fakeExe, 'stub');
      const batPath = path.join(binDir, 'agentapi.bat');
      await fs.writeFile(batPath, `@echo off\r\n"${fakeExe}" agentapi %*\r\n`, 'utf8');

      const found = discoverAgentApiCommand({
        platform: 'win32',
        env: { PATH: '', USERPROFILE: home },
        homeDir: home,
      });
      expect(found).not.toBeNull();
      expect(found?.displayPath).toBe(batPath);
      expect(found?.command).toBe(fakeExe);
      expect(found?.prefixArgs).toEqual(['agentapi']);
      expect(found?.viaCmdShell).toBe(false);
    });

    it('discovers macOS default ~/.gemini/antigravity/bin/agentapi path', async () => {
      const home = await makeTempDir('pw-mac-home-');
      const binDir = path.join(home, '.gemini', 'antigravity', 'bin');
      await fs.mkdir(binDir, { recursive: true });
      const posixBin = path.join(binDir, 'agentapi');
      await fs.writeFile(posixBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      const found = discoverAgentApiCommand({
        platform: 'darwin',
        env: { PATH: '' },
        homeDir: home,
      });
      // On Windows NTFS, X_OK check always succeeds for existing files.
      expect(found?.displayPath).toBe(posixBin);
      expect(found?.viaCmdShell).toBe(false);
    });

    it('falls back to ANTIGRAVITY_AGENTAPI_EXE when wrappers are absent', async () => {
      const dir = await makeTempDir('pw-ls-fallback-');
      const fakeLs = path.join(dir, 'language_server.exe');
      await fs.writeFile(fakeLs, 'stub');

      const found = discoverAgentApiCommand({
        platform: 'win32',
        env: { PATH: '', ANTIGRAVITY_AGENTAPI_EXE: fakeLs },
        homeDir: dir,
      });
      expect(found?.command).toBe(fakeLs);
      expect(found?.prefixArgs).toEqual(['agentapi']);
    });
  });

  describe('SpawnAgentApiRunner', () => {
    it('invokes mock node shim cleanly preserving multiline Chinese prompts and flags', async () => {
      const dir = await makeTempDir('pw-spawn-mock-');
      const scriptPath = path.join(dir, 'mock-agentapi.mjs');
      await fs.writeFile(
        scriptPath,
        `
const args = process.argv.slice(2);
if (args[0] === 'new-conversation') {
  console.log(JSON.stringify({ conversationId: 'conv-created-77', receivedArgs: args }));
} else if (args[0] === 'send-message') {
  console.log(JSON.stringify({ ok: true, receivedArgs: args }));
} else if (args[0] === 'get-conversation-metadata') {
  console.log(JSON.stringify({ response: { id: args[1], title: '论文草稿' } }));
} else {
  console.error('unknown command');
  process.exit(2);
}
`,
        'utf8',
      );

      let executablePath = scriptPath;
      if (process.platform === 'win32') {
        const batPath = path.join(dir, 'agentapi.bat');
        await fs.writeFile(batPath, `@echo off\r\nnode "${scriptPath}" %*\r\n`, 'utf8');
        executablePath = batPath;
      } else {
        await fs.writeFile(
          scriptPath,
          `#!/usr/bin/env node\n${await fs.readFile(scriptPath, 'utf8')}`,
          { mode: 0o755 },
        );
      }

      const runner = new SpawnAgentApiRunner({ executablePath });
      expect(runner.isAvailable()).toBe(true);

      const prompt = '第一行：中文学术论文 "引用" & 符号 | 100%\n第二行：严禁造句。';
      const created = await runner.newConversation({
        model: 'gemini-4-neon-xhigh',
        title: '[论文工作台] 数字经济研究',
        prompt,
      });
      expect(created.conversationId).toBe('conv-created-77');
      const createPayload = JSON.parse(created.rawOutput) as { receivedArgs: string[] };
      expect(createPayload.receivedArgs).toEqual([
        'new-conversation',
        '--model=gemini-4-neon-xhigh',
        '--title=[论文工作台] 数字经济研究',
        prompt,
      ]);

      const sent = await runner.sendMessage({
        conversationId: 'conv-created-77',
        asUser: true,
        model: 'gemini-4-carbon-high',
        content: '请结合 [E1] 改写该段\n保持严谨学术语气。',
      });
      const sendPayload = JSON.parse(sent.rawOutput) as { receivedArgs: string[] };
      expect(sendPayload.receivedArgs).toEqual([
        'send-message',
        '--as-user',
        '--model=gemini-4-carbon-high',
        'conv-created-77',
        '请结合 [E1] 改写该段\n保持严谨学术语气。',
      ]);

      const compacted = await runner.compact('conv-created-77');
      const compactPayload = JSON.parse(compacted.rawOutput) as { receivedArgs: string[] };
      expect(compactPayload.receivedArgs).toEqual([
        'send-message',
        '--as-user',
        'conv-created-77',
        '/compact',
      ]);

      const meta = await runner.getConversationMetadata('conv-created-77');
      expect(meta).toEqual({ response: { id: 'conv-created-77', title: '论文草稿' } });
    });
  });
});
