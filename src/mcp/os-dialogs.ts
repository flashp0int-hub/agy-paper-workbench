/**
 * Cross-platform native desktop OS dialogs (folder/open/save pickers + reveal in
 * Explorer / Finder) with graceful fallback so in-app path input always works.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  OsPickPathArgs,
  OsPickPathResult,
  OsRevealPathResult,
} from '../shared/types';

function runProcess(
  command: string,
  args: string[],
  envExtra?: Record<string, string>,
  timeoutMs = 120_000
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false,
      env: {
        ...process.env,
        ...(envExtra ?? {}),
      },
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve({ code: null, stdout, stderr: '对话框等待超时' });
      }
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      }
    });
  });
}

function buildWinFormsFilter(filters?: Array<{ name: string; extensions: string[] }>): string {
  if (!filters || filters.length === 0) return '所有文件 (*.*)|*.*';
  const parts = filters
    .map((f) => {
      const exts = f.extensions
        .map((e) => e.replace(/^\*?\./, '').trim())
        .filter(Boolean)
        .map((e) => `*.${e}`)
        .join(';');
      if (!exts) return null;
      const safeName = f.name.replace(/\|/g, '/');
      return `${safeName} (${exts})|${exts}`;
    })
    .filter((x): x is string => Boolean(x));
  return parts.length > 0 ? `${parts.join('|')}|所有文件 (*.*)|*.*` : '所有文件 (*.*)|*.*';
}

async function pickPathWindows(args: OsPickPathArgs): Promise<OsPickPathResult> {
  const env: Record<string, string> = {
    PW_TITLE: args.title ?? '',
    PW_DEFAULT_PATH: args.defaultPath ?? '',
    PW_DEFAULT_NAME: args.defaultFileName ?? '',
    PW_FILTER: buildWinFormsFilter(args.filters),
  };

  let script = '';
  if (args.kind === 'folder') {
    script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      'if ($env:PW_TITLE) { $d.Description = $env:PW_TITLE }',
      'if ($env:PW_DEFAULT_PATH -and (Test-Path -LiteralPath $env:PW_DEFAULT_PATH)) { $d.SelectedPath = $env:PW_DEFAULT_PATH }',
      '$r = $d.ShowDialog()',
      'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($d.SelectedPath) } else { [Console]::WriteLine("__PW_CANCEL__") }',
    ].join('; ');
  } else if (args.kind === 'open_file') {
    script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      'if ($env:PW_TITLE) { $d.Title = $env:PW_TITLE }',
      'if ($env:PW_FILTER) { $d.Filter = $env:PW_FILTER }',
      'if ($env:PW_DEFAULT_PATH -and (Test-Path -LiteralPath $env:PW_DEFAULT_PATH)) { $d.InitialDirectory = $env:PW_DEFAULT_PATH }',
      '$r = $d.ShowDialog()',
      'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($d.FileName) } else { [Console]::WriteLine("__PW_CANCEL__") }',
    ].join('; ');
  } else {
    script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.SaveFileDialog',
      'if ($env:PW_TITLE) { $d.Title = $env:PW_TITLE }',
      'if ($env:PW_FILTER) { $d.Filter = $env:PW_FILTER }',
      'if ($env:PW_DEFAULT_PATH -and (Test-Path -LiteralPath $env:PW_DEFAULT_PATH)) { $d.InitialDirectory = $env:PW_DEFAULT_PATH }',
      'if ($env:PW_DEFAULT_NAME) { $d.FileName = $env:PW_DEFAULT_NAME }',
      '$d.OverwritePrompt = $true',
      '$r = $d.ShowDialog()',
      'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($d.FileName) } else { [Console]::WriteLine("__PW_CANCEL__") }',
    ].join('; ');
  }

  const res = await runProcess(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
    env
  );
  if (res.code !== 0) {
    return {
      cancelled: false,
      path: null,
      fallbackRequired: true,
      error: res.stderr.trim() || '无法唤起系统文件对话框，请手动输入路径。',
    };
  }
  const out = res.stdout.trim();
  if (!out || out === '__PW_CANCEL__') {
    return { cancelled: true, path: null };
  }
  return { cancelled: false, path: out };
}

async function pickPathMac(args: OsPickPathArgs): Promise<OsPickPathResult> {
  const title = args.title || (args.kind === 'folder' ? '选择文件夹' : args.kind === 'save_file' ? '另存为' : '选择文件');
  let script = '';
  const osaArgs: string[] = [title];

  if (args.kind === 'folder') {
    script = [
      'on run argv',
      '  set p to choose folder with prompt (item 1 of argv)',
      '  return POSIX path of p',
      'end run',
    ].join('\n');
  } else if (args.kind === 'open_file') {
    const exts = (args.filters ?? []).flatMap((f) =>
      f.extensions.map((e) => e.replace(/^\*?\./, '').trim()).filter(Boolean)
    );
    const typeClause =
      exts.length > 0 ? ` of type {${exts.map((e) => `"${e}"`).join(', ')}}` : '';
    script = [
      'on run argv',
      `  set p to choose file with prompt (item 1 of argv)${typeClause}`,
      '  return POSIX path of p',
      'end run',
    ].join('\n');
  } else {
    osaArgs.push(args.defaultFileName || 'paper.docx');
    script = [
      'on run argv',
      '  set p to choose file name with prompt (item 1 of argv) default name (item 2 of argv)',
      '  return POSIX path of p',
      'end run',
    ].join('\n');
  }

  const res = await runProcess('osascript', ['-e', script, '--', ...osaArgs]);
  if (res.code !== 0) {
    if (res.stderr.includes('-128') || /cancel/i.test(res.stderr)) {
      return { cancelled: true, path: null };
    }
    return {
      cancelled: false,
      path: null,
      fallbackRequired: true,
      error: res.stderr.trim() || '无法唤起 macOS 文件对话框，请手动输入路径。',
    };
  }
  const out = res.stdout.trim();
  if (!out) return { cancelled: true, path: null };
  return { cancelled: false, path: out };
}

export async function osPickPath(args: OsPickPathArgs): Promise<OsPickPathResult> {
  try {
    if (process.platform === 'win32') return await pickPathWindows(args);
    if (process.platform === 'darwin') return await pickPathMac(args);
    return {
      cancelled: false,
      path: null,
      fallbackRequired: true,
      error: '当前平台暂不支持原生系统文件对话框，请使用手动路径输入或文件上传。',
    };
  } catch (err) {
    return {
      cancelled: false,
      path: null,
      fallbackRequired: true,
      error: err instanceof Error ? err.message : '唤起系统对话框失败',
    };
  }
}

export async function osRevealPath(targetPath: string): Promise<OsRevealPathResult> {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: `路径不存在：${resolved}` };
  }
  try {
    const stat = fs.statSync(resolved);
    if (process.platform === 'win32') {
      const child = stat.isDirectory()
        ? spawn('explorer.exe', [resolved], { detached: true, stdio: 'ignore' })
        : spawn('explorer.exe', [`/select,${resolved}`], { detached: true, stdio: 'ignore' });
      child.unref();
      return { ok: true };
    }
    if (process.platform === 'darwin') {
      const child = stat.isDirectory()
        ? spawn('open', [resolved], { detached: true, stdio: 'ignore' })
        : spawn('open', ['-R', resolved], { detached: true, stdio: 'ignore' });
      child.unref();
      return { ok: true };
    }
    const dir = stat.isDirectory() ? resolved : path.dirname(resolved);
    const child = spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '无法在系统文件管理器中定位该路径',
    };
  }
}
