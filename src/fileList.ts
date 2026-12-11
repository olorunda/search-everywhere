import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { excludedGlobs } from './types';

const MAX_FILES = 300_000;

/** Locate ripgrep: user setting -> copy bundled with the editor -> PATH. */
export function findRipgrep(): string {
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
 * ripgrep arguments that define "project" vs "non-project" scope, shared by
 * file listing, indexing and text search:
 *  - project: honours .gitignore/.ignore plus files.exclude + search.exclude
 *  - non-project: everything except .git (vendor/, node_modules/, ignored files)
 */
export function scopeArgs(includeNonProject: boolean, extraExcludes: string[] = []): string[] {
  const args = ['--hidden', '--no-require-git', '-g', '!.git'];
  if (includeNonProject) args.push('--no-ignore');
  else for (const g of excludedGlobs()) args.push('-g', `!${g}`);
  for (const g of extraExcludes) args.push('-g', `!${g}`);
  return args;
}

function rgFiles(cwd: string, args: string[], limit: number): Promise<string[] | undefined> {
  return new Promise((resolve) => {
    const out: string[] = [];
    let buf = '';
    let child;
    try {
      child = spawn(findRipgrep(), ['--files', ...args], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve(undefined);
      return;
    }
    child.on('error', () => resolve(undefined));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const l of lines) if (l && out.length < limit) out.push(l);
      if (out.length >= limit) child.kill();
    });
    // ripgrep exits 1 when nothing matched: still a valid (empty) answer.
    child.on('close', () => {
      if (buf && out.length < limit) out.push(buf);
      resolve(out);
    });
  });
}

/** List workspace files in a scope. Falls back to findFiles if ripgrep is unavailable. */
export async function listFiles(includeNonProject: boolean, extraExcludes: string[] = []): Promise<vscode.Uri[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const result: vscode.Uri[] = [];
  const args = scopeArgs(includeNonProject, extraExcludes);
  for (const folder of folders) {
    if (folder.uri.scheme !== 'file') continue;
    const rel = await rgFiles(folder.uri.fsPath, args, MAX_FILES - result.length);
    if (rel === undefined) return fallback(includeNonProject, extraExcludes);
    for (const r of rel) result.push(vscode.Uri.file(path.join(folder.uri.fsPath, r)));
  }
  if (folders.some((f) => f.uri.scheme !== 'file')) return fallback(includeNonProject, extraExcludes);
  return result;
}

async function fallback(includeNonProject: boolean, extraExcludes: string[]): Promise<vscode.Uri[]> {
  const globs = [...(includeNonProject ? [] : excludedGlobs()), ...extraExcludes];
  return vscode.workspace.findFiles('**/*', globs.length ? `{${globs.join(',')}}` : undefined, MAX_FILES);
}
