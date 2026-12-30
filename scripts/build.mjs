import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = __dirname.endsWith('scripts') ? path.resolve(__dirname, '..') : __dirname;
const distDir = path.resolve(rootDir, 'dist');
const args = new Set(process.argv.slice(2));
const uiOnly = args.has('--ui-only');
const nodeOnly = args.has('--node-only');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyCmaps() {
  const srcCmaps = path.resolve(rootDir, 'node_modules/pdfjs-dist/cmaps');
  const dstCmaps = path.resolve(distDir, 'pdf-cmaps');
  if (!fs.existsSync(srcCmaps)) {
    console.warn('[build] pdfjs-dist/cmaps not found; skipping CMap copy.');
    return;
  }
  fs.rmSync(dstCmaps, { recursive: true, force: true });
  fs.cpSync(srcCmaps, dstCmaps, { recursive: true });
  const count = fs.readdirSync(dstCmaps).length;
  console.log(`[build] Copied ${count} PDF CMap files -> dist/pdf-cmaps/`);
}

function copyPdfWorkerIfNeeded() {
  const workerCandidates = [
    'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
    'node_modules/pdfjs-dist/build/pdf.worker.mjs',
  ];
  for (const rel of workerCandidates) {
    const abs = path.resolve(rootDir, rel);
    if (fs.existsSync(abs)) {
      const dst = path.resolve(distDir, 'pdf.worker.mjs');
      fs.copyFileSync(abs, dst);
      console.log(`[build] Copied ${rel} -> dist/pdf.worker.mjs`);
      return;
    }
  }
}

async function buildNodeBundles() {
  const mcpEntry = path.resolve(rootDir, 'src/mcp/index.ts');
  const sidecarEntry = path.resolve(rootDir, 'src/sidecar/index.ts');

  const commonOptions = {
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    minify: false,
    banner: {
      js: [
        "import { createRequire as __pwCreateRequire } from 'node:module';",
        "import { fileURLToPath as __pwFileURLToPath } from 'node:url';",
        "import { dirname as __pwDirname } from 'node:path';",
        'const require = __pwCreateRequire(import.meta.url);',
        'const __filename = __pwFileURLToPath(import.meta.url);',
        'const __dirname = __pwDirname(__filename);',
      ].join('\n'),
    },
    external: ['node:*'],
  };

  if (fs.existsSync(mcpEntry)) {
    await esbuild({
      ...commonOptions,
      entryPoints: [mcpEntry],
      outfile: path.resolve(distDir, 'mcp-server.mjs'),
      external: ['node:*', 'canvas'],
      logOverride: { 'empty-import-meta': 'silent' },
    });
    const sizeKB = (fs.statSync(path.resolve(distDir, 'mcp-server.mjs')).size / 1024).toFixed(1);
    console.log(`[build] dist/mcp-server.mjs built (${sizeKB} KB)`);
  } else {
    console.warn('[build] src/mcp/index.ts not present yet; skipped.');
  }

  if (fs.existsSync(sidecarEntry)) {
    await esbuild({
      ...commonOptions,
      entryPoints: [sidecarEntry],
      outfile: path.resolve(distDir, 'sidecar.mjs'),
      logOverride: { 'empty-import-meta': 'silent' },
    });
    const sizeKB = (fs.statSync(path.resolve(distDir, 'sidecar.mjs')).size / 1024).toFixed(1);
    console.log(`[build] dist/sidecar.mjs built (${sizeKB} KB)`);
  } else {
    console.warn('[build] src/sidecar/index.ts not present yet; skipped.');
  }
}

async function buildUiBundle() {
  const uiEntry = path.resolve(rootDir, 'src/ui/index.html');
  if (!fs.existsSync(uiEntry)) {
    console.warn('[build] src/ui/index.html not present yet; skipped.');
    return;
  }

  await viteBuild({
    configFile: path.resolve(rootDir, 'vite.config.ts'),
    logLevel: 'info',
  });

  const producedIndex = path.resolve(distDir, 'index.html');
  const targetUi = path.resolve(distDir, 'ui.html');
  if (fs.existsSync(producedIndex)) {
    fs.renameSync(producedIndex, targetUi);
  }

  const assetsDir = path.resolve(distDir, 'assets');
  if (fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).length === 0) {
    fs.rmSync(assetsDir, { recursive: true, force: true });
  }

  if (fs.existsSync(targetUi)) {
    const sizeBytes = fs.statSync(targetUi).size;
    const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
    console.log(`[build] dist/ui.html built (${sizeMB} MiB)`);
    if (sizeBytes > 10 * 1024 * 1024) {
      throw new Error(`dist/ui.html exceeds 10 MiB MCP App limit (${sizeMB} MiB)`);
    }
  }
}

async function main() {
  ensureDir(distDir);
  if (!uiOnly) {
    copyCmaps();
    copyPdfWorkerIfNeeded();
    await buildNodeBundles();
  }
  if (!nodeOnly) {
    await buildUiBundle();
  }
  console.log('[build] Done.');
}

main().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
