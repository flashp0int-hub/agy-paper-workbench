import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createPaperWorkbenchServer } from '../../src/mcp/index';
import {
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  MCP_TOOL_NAMES,
  PLUGIN_DISPLAY_NAME,
} from '../../src/shared/types';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe('MCP Server protocol & metadata contract', () => {
  it('registers ui:// resource, global entrypoint open_paper_workbench (<50KB), and all app-only tools', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcp-srv-'));
    const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcp-root-'));
    cleanups.push(() => {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(pluginRoot, { recursive: true, force: true });
    });
    fs.mkdirSync(path.join(pluginRoot, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(pluginRoot, 'dist', 'ui.html'),
      '<!doctype html><html><body>OK</body></html>',
      'utf8'
    );

    const srv = createPaperWorkbenchServer({ dataDir, pluginRoot });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '1.0.0' }, {});

    await srv.server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanups.push(async () => {
      await client.close();
      await srv.server.close();
      srv.close();
    });

    // 1. Check UI resource
    const resList = await client.listResources();
    const appRes = resList.resources.find((r) => r.uri === MCP_APP_RESOURCE_URI);
    expect(appRes).toBeDefined();
    expect(appRes?.mimeType).toBe(MCP_APP_MIME_TYPE);

    const resRead = await client.readResource({ uri: MCP_APP_RESOURCE_URI });
    expect(resRead.contents[0]?.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(String((resRead.contents[0] as { text?: string }).text)).toContain('OK');

    // 2. Check ALL tool definitions & visibility metadata
    const toolsList = await client.listTools();
    const byName = new Map(toolsList.tools.map((t) => [t.name, t]));
    const expectedNames = Object.values(MCP_TOOL_NAMES);
    for (const toolName of expectedNames) {
      expect(byName.has(toolName), `missing tool: ${toolName}`).toBe(true);
    }

    const entryTool = byName.get(MCP_TOOL_NAMES.openPaperWorkbench)!;
    const entryMeta = (entryTool as unknown as { _meta?: Record<string, unknown> })._meta;
    expect((entryMeta?.ui as { resourceUri?: string })?.resourceUri).toBe(MCP_APP_RESOURCE_URI);
    expect(
      (
        entryMeta?.['com.google.antigravity/ui'] as {
          entrypoints?: Array<{ type: string; title: string }>;
        }
      )?.entrypoints
    ).toEqual([{ type: 'global', title: PLUGIN_DISPLAY_NAME }]);

    for (const toolName of expectedNames) {
      if (toolName === MCP_TOOL_NAMES.openPaperWorkbench) continue;
      const tool = byName.get(toolName)!;
      const meta = (tool as unknown as { _meta?: { ui?: { visibility?: string[] } } })._meta;
      expect(meta?.ui?.visibility, `tool ${toolName} must be app-only`).toEqual(['app']);
    }

    // 3. Call open_paper_workbench with `{}` and verify compact payload < 50 KB
    const openRes = await client.callTool({
      name: MCP_TOOL_NAMES.openPaperWorkbench,
      arguments: {},
    });
    const serialized = JSON.stringify(openRes);
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThan(50 * 1024);
    const sc = (openRes as { structuredContent?: Record<string, unknown> }).structuredContent;
    expect(sc?.activeProject).toBeTruthy();
    expect(Array.isArray(sc?.modelCatalog)).toBe(true);
    expect(sc?.sidecarReady).toBe(false);
    expect(String(sc?.sidecarMessage)).toContain('Sidecar');

    // 4. Smoke-test project_create & doc_load & docx_export
    const createRes = await client.callTool({
      name: MCP_TOOL_NAMES.projectCreate,
      arguments: { name: '协议测试论文' },
    });
    const projId = (
      (createRes as { structuredContent?: { project?: { id: string } } }).structuredContent?.project?.id
    )!;
    expect(projId).toBeTruthy();

    const exportRes = await client.callTool({
      name: MCP_TOOL_NAMES.docxExport,
      arguments: { projectId: projId },
    });
    const expSc = (
      exportRes as { structuredContent?: { filePath: string; byteSize: number; ommlConvertedCount: number } }
    ).structuredContent!;
    expect(fs.existsSync(expSc.filePath)).toBe(true);
    expect(expSc.ommlConvertedCount).toBeGreaterThanOrEqual(1);
  });
});
