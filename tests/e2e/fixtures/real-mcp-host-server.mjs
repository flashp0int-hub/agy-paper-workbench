#!/usr/bin/env node
/**
 * Real SEP-1865 MCP App `postMessage` Host Server for browser E2E verification.
 * Spawns the built `dist/mcp-server.mjs` over stdio JSON-RPC (NO mock adapter!),
 * reads `ui://paper-workbench/app.html` from it, hosts it inside an isolated iframe,
 * and proxies every `tools/call` back to the real MCP server while recording RPC logs.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const REPO_ROOT = path.resolve(process.cwd());
const DIST_MCP = path.join(REPO_ROOT, 'dist', 'mcp-server.mjs');
const PORT = Number(process.env.PW_HOST_PORT || 4195);
const THEME = process.env.PW_HOST_THEME === 'dark' ? 'dark' : 'light';
const KEEP_DATA_DIR = process.env.PW_HOST_DATA_DIR;

const dataDir = KEEP_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'pw-real-host-'));
fs.mkdirSync(dataDir, { recursive: true });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [DIST_MCP, `--data-dir=${dataDir}`, `--plugin-root=${REPO_ROOT}`],
});
const mcpClient = new Client({ name: 'real-mcp-host-e2e', version: '1.0.0' }, {});
await mcpClient.connect(transport);

const uiResource = await mcpClient.readResource({ uri: 'ui://paper-workbench/app.html' });
const uiHtml = String(uiResource.contents[0]?.text ?? '');
const initialOpen = await mcpClient.callTool({ name: 'open_paper_workbench', arguments: {} });

const rpcLog = [];

const hostPageHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Real MCP App Host Harness</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
  </style>
</head>
<body>
  <iframe id="app-frame" src="/app"></iframe>
  <script>
    const frame = document.getElementById('app-frame');
    const INITIAL_RESULT = ${JSON.stringify(initialOpen)};
    const HOST_THEME = ${JSON.stringify(THEME)};

    window.addEventListener('message', async (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
      const target = frame.contentWindow;
      if (!target) return;

      if (msg.method === 'ui/initialize' && msg.id !== undefined) {
        target.postMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion || '2025-11-21',
            hostInfo: { name: 'antigravity-real-host-e2e', version: '1.0.0' },
            hostCapabilities: { serverTools: {}, openLinks: {} },
            hostContext: {
              theme: HOST_THEME,
              platform: 'web',
              displayMode: 'inline',
              locale: 'zh-CN',
              timeZone: 'Asia/Shanghai',
            },
          },
        }, '*');
        return;
      }

      if (msg.method === 'ui/notifications/initialized') {
        target.postMessage({
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-result',
          params: INITIAL_RESULT,
        }, '*');
        return;
      }

      if (msg.method === 'tools/call' && msg.id !== undefined) {
        try {
          const resp = await fetch('/api/call-tool', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(msg.params),
          });
          const result = await resp.json();
          target.postMessage({ jsonrpc: '2.0', id: msg.id, result }, '*');
        } catch (err) {
          target.postMessage({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: String(err) },
          }, '*');
        }
        return;
      }

      if (msg.method === 'ui/open-link' && msg.id !== undefined) {
        target.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
        return;
      }

      if (msg.method === 'ping' && msg.id !== undefined) {
        target.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
      }
    });
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/' || url.pathname === '/host') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(hostPageHtml);
    return;
  }
  if (url.pathname === '/app') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(uiHtml);
    return;
  }
  if (url.pathname === '/api/call-tool' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const params = JSON.parse(body || '{}');
    const result = await mcpClient.callTool({
      name: params.name,
      arguments: params.arguments || {},
    });
    rpcLog.push({
      name: params.name,
      args: params.arguments || {},
      isError: Boolean(result.isError),
      timestamp: Date.now(),
      ...(result.isError ? { errorText: result.content?.[0]?.text } : {}),
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
    return;
  }
  if (url.pathname === '/api/rpc-log') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ dataDir, rpcLog }));
    return;
  }
  if (url.pathname === '/api/doc-check') {
    const projectId = url.searchParams.get('projectId') || initialOpen.structuredContent?.activeProject?.id;
    const doc = await mcpClient.callTool({ name: 'doc_load', arguments: { projectId } });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(doc));
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`REAL_MCP_HOST_READY http://127.0.0.1:${PORT}/ dataDir=${dataDir}`);
});

const shutdown = async () => {
  server.close();
  try {
    await mcpClient.close();
  } catch {}
  if (!KEEP_DATA_DIR) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  }
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
