#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PLUGIN_ID = 'agy-paper-workbench';

function parseArgs(argv) {
  const opts = {
    purgeData: false,
    targetDir: path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN_ID),
    dataDir: path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID),
  };
  for (const arg of argv) {
    if (arg === '--purge-data') opts.purgeData = true;
    else if (arg.startsWith('--target-dir=')) {
      opts.targetDir = path.resolve(arg.slice('--target-dir='.length));
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = path.resolve(arg.slice('--data-dir='.length));
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (fs.existsSync(opts.targetDir)) {
    fs.rmSync(opts.targetDir, { recursive: true, force: true });
    console.log(`[uninstall] 已移除插件目录：${opts.targetDir}`);
  } else {
    console.log(`[uninstall] 插件目录不存在，无需移除：${opts.targetDir}`);
  }

  if (opts.purgeData) {
    if (fs.existsSync(opts.dataDir)) {
      fs.rmSync(opts.dataDir, { recursive: true, force: true });
      console.log(`[uninstall] 已清理插件数据目录：${opts.dataDir}`);
    } else {
      console.log(`[uninstall] 数据目录不存在：${opts.dataDir}`);
    }
  } else {
    console.log(`[uninstall] 已保留论文与文风数据目录：${opts.dataDir}`);
    console.log('[uninstall] 如需同时删除全部本地数据，请附加参数 --purge-data。');
  }
}

main();
