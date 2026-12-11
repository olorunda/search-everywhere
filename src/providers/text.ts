import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { ChildProcess, spawn } from 'child_process';
import { SearchContext, SeItem, SPLIT_BUTTON, excludedGlobs, openLocation } from '../types';

/** Locate ripgrep: user setting -> copy bundled with the editor -> PATH. */
function findRipgrep(): string {
  const custom = vscode.workspace.getConfiguration('searchEverywhere').get<string>('ripgrepPath');
  if (custom) return custom;
  const exe = process.platform === 'win32' ? 'rg.exe' : 'rg';
  for (const dir of ['node_modules', 'node_modules.asar.unpacked']) {
    for (const pkg of ['@vscode/ripgrep', 'vscode-ripgrep']) {
      const candidate = path.join(vscode.env.appRoot, dir, pkg, 'bin', exe);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return exe;
}

/**
 * Text tab: literal, smart-case search across the workspace with ripgrep.
 * Project scope honours .gitignore plus files.exclude/search.exclude;
 * "Include non-project items" searches everything except .git.
 */
export class TextProvider implements vscode.Disposable {
  private current: ChildProcess | undefined;
  private rg: string | undefined;

  cancel() {
    this.current?.kill();
    this.current = undefined;
  }

  search(ctx: SearchContext): Promise<SeItem[]> {
    this.cancel();
    const minLen = vscode.workspace.getConfiguration('searchEverywhere').get<number>('textSearchMinLength', 2);
    const folders = vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === 'file') ?? [];
    if (ctx.query.trim().length < minLen || folders.length === 0) return Promise.resolve([]);

    this.rg ??= findRipgrep();
    const args = ['--json', '--fixed-strings', '--smart-case', '--max-columns', '400', '--max-count', '20', '--max-filesize', '2M'];
    if (ctx.includeNonProject) {
      args.push('--no-ignore', '--hidden', '-g', '!.git');
    } else {
      for (const glob of excludedGlobs()) args.push('-g', `!${glob}`);
    }
    args.push('--', ctx.query, ...folders.map((f) => f.uri.fsPath));

    return new Promise((resolve) => {
      const items: SeItem[] = [];
      let buffer = '';
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve(items);
      };

      let child: ChildProcess;
      try {
        child = spawn(this.rg!, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        resolve([]);
        return;
      }
      this.current = child;
      child.on('error', () => {
        vscode.window.showWarningMessage('Search Everywhere: ripgrep not found. Set "searchEverywhere.ripgrepPath".');
        finish();
      });
      child.on('close', finish);

      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (chunk: string) => {
        buffer += chunk;
        let nl: number;
        while ((nl = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          const item = parseMatch(line);
          if (item) items.push(item);
          if (items.length >= ctx.limit) {
            child.kill();
            finish();
            return;
          }
        }
      });
    });
  }

  dispose() {
    this.cancel();
  }
}

function parseMatch(json: string): SeItem | undefined {
  let msg: any;
  try {
    msg = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (msg.type !== 'match') return undefined;
  const file: string | undefined = msg.data.path?.text;
  const text: string | undefined = msg.data.lines?.text;
  if (!file || text === undefined) return undefined;

  const uri = vscode.Uri.file(file);
  const line: number = msg.data.line_number;
  const raw = text.replace(/\r?\n$/, '');
  const startByte: number = msg.data.submatches?.[0]?.start ?? 0;
  // ripgrep reports byte offsets; convert to a character column.
  const column = Buffer.from(raw, 'utf8').subarray(0, startByte).toString('utf8').length + 1;
  const trimmed = raw.trimStart();
  const shown = trimmed.length > 160 ? trimmed.slice(0, 160) + '…' : trimmed;

  return {
    label: shown || ' ',
    description: `${vscode.workspace.asRelativePath(uri)}:${line}`,
    iconPath: new vscode.ThemeIcon('symbol-text'),
    alwaysShow: true,
    buttons: [SPLIT_BUTTON],
    uri,
    run: (opts) => openLocation(uri, { ...opts, line, column }),
  };
}
