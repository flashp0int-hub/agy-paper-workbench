#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ID = 'agy-paper-workbench';

const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 13;

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    forceBuild: false,
    targetDir: path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_ID),
  };
  for (const arg of argv) {
    if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--build') opts.forceBuild = true;
    else if (arg.startsWith('--target-dir=')) {
      opts.targetDir = path.resolve(arg.slice('--target-dir='.length));
    }
  }
  return opts;
}

function checkNodeVersion() {
  const [majorStr, minorStr] = process.versions.node.split('.');
  const major = Number(majorStr);
  const minor = Number(minorStr);
  if (major < MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor < MIN_NODE_MINOR)) {
    console.warn(
      `[install] 警告：当前 Node.js 版本为 v${process.versions.node}，建议使用 >= v${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0（需要内置 node:sqlite）。`
    );
    console.warn('[install] Antigravity 运行时会使用内置 Node，构建阶段如报错请先升级本地 Node.js。');
  } else {
    console.log(`[install] Node.js v${process.versions.node} 环境检查通过。`);
  }
}

function hasRequiredDistArtifacts() {
  const required = [
    'dist/mcp-server.mjs',
    'dist/sidecar.mjs',
    'dist/ui.html',
  ];
  return required.every((rel) => fs.existsSync(path.join(__dirname, rel)));
}

function ensureBuilt(opts) {
  const present = hasRequiredDistArtifacts();
  if (opts.skipBuild) {
    if (!present) {
      throw new Error('缺少 dist/ 预构建产物，且指定了 --skip-build。请先执行 npm ci && npm run build。');
    }
    return;
  }
  if (present && !opts.forceBuild) {
    console.log('[install] 检测到完整预构建产物 dist/，跳过编译（零编译即装）。');
    return;
  }
  console.log('[install] 未检测到完整 dist/ 产物，正在安装依赖并执行构建…');
  if (!fs.existsSync(path.join(__dirname, 'node_modules'))) {
    execSync('npm ci', { cwd: __dirname, stdio: 'inherit' });
  }
  execSync('npm run build', { cwd: __dirname, stdio: 'inherit' });
  if (!hasRequiredDistArtifacts()) {
    throw new Error('构建完成但仍缺少必需的 dist/ 产物。');
  }
}

function isBusyOrPermError(err) {
  const code = err && typeof err === 'object' ? err.code : '';
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function pruneStaleFiles(srcDir, dstDir) {
  if (!fs.existsSync(dstDir)) return;
  for (const entry of fs.readdirSync(dstDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (!fs.existsSync(srcPath)) {
      try {
        fs.rmSync(dstPath, { recursive: true, force: true });
      } catch (err) {
        if (!isBusyOrPermError(err)) throw err;
        console.warn(`[install] 警告：旧文件被占用，已跳过清理：${dstPath}`);
      }
      continue;
    }
    if (entry.isDirectory() && fs.statSync(srcPath).isDirectory()) {
      pruneStaleFiles(srcPath, dstPath);
    }
  }
}

function copyInPlace(stageDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(stageDir, targetDir, { recursive: true, force: true });
  for (const sub of ['assets', 'sidecars', 'dist']) {
    pruneStaleFiles(path.join(stageDir, sub), path.join(targetDir, sub));
  }
}

function copyRuntimeBundle(targetDir) {
  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });

  const stageDir = path.join(parentDir, `.${PLUGIN_ID}.staging-${process.pid}-${Date.now()}`);
  const backupDir = path.join(parentDir, `.${PLUGIN_ID}.backup-${process.pid}-${Date.now()}`);

  const entries = [
    'plugin.json',
    'mcp_config.json',
    'README.md',
    'assets',
    'sidecars',
    'dist',
  ];

  let usedInPlaceFallback = false;
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    for (const rel of entries) {
      const src = path.join(__dirname, rel);
      if (!fs.existsSync(src)) {
        if (rel === 'README.md') continue;
        throw new Error(`缺少必需插件文件或目录：${rel}`);
      }
      const dst = path.join(stageDir, rel);
      fs.cpSync(src, dst, { recursive: true });
    }

    // Prefer atomic directory swap; fall back to in-place update when Windows holds directory handles.
    const hadExisting = fs.existsSync(targetDir);
    let movedExisting = false;
    if (hadExisting) {
      try {
        fs.renameSync(targetDir, backupDir);
        movedExisting = true;
      } catch (renameErr) {
        if (!isBusyOrPermError(renameErr)) throw renameErr;
        console.warn(
          `[install] 检测到目标目录正被运行中的进程占用（${renameErr.code}），切换为就地覆盖升级模式…`
        );
        copyInPlace(stageDir, targetDir);
        usedInPlaceFallback = true;
      }
    }

    if (!usedInPlaceFallback) {
      try {
        fs.renameSync(stageDir, targetDir);
        if (movedExisting) {
          fs.rmSync(backupDir, { recursive: true, force: true });
        }
      } catch (swapErr) {
        if (movedExisting && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
          fs.renameSync(backupDir, targetDir);
        }
        throw swapErr;
      }
    }
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch (cleanupErr) {
      if (!isBusyOrPermError(cleanupErr)) throw cleanupErr;
      console.warn(`[install] 提示：临时暂存目录暂被系统占用，可稍后手动删除：${stageDir}`);
    }
  }
  return { usedInPlaceFallback };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log(`[install] 正在安装「论文工作台」(${PLUGIN_ID})…`);
  checkNodeVersion();
  ensureBuilt(opts);
  const { usedInPlaceFallback } = copyRuntimeBundle(opts.targetDir);

  console.log('');
  console.log(`[install] 安装完成！目标目录：${opts.targetDir}`);
  if (usedInPlaceFallback) {
    console.log(
      '[install] 提示：本次采用就地覆盖升级。若 MCP Server / Sidecar 正在运行，请在 Antigravity 的 MCP Servers 设置中刷新重启该服务（或重启一次 Antigravity）以加载新版本。'
    );
  }
  console.log('');
  console.log('首次启用指引：');
  console.log('  1. 打开 Antigravity，进入左侧「插件 (Plugins / Customizations) → 已安装」。');
  console.log('  2. 找到「论文工作台 (agy-paper-workbench)」并点击启用。');
  console.log('  3. 若弹出 Sidecar「论文工作台 AI 会话桥接」权限确认框，请点击「启用 / 允许」。');
  console.log('  4. 随后即可在左侧边栏「插件」下方直接点开「论文工作台」。');
  console.log('  * 如首次安装后页面未立即显示该插件，请刷新插件页或重启一次 Antigravity。');
}

main();
