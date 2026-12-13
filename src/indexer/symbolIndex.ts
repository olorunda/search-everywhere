import * as vscode from 'vscode';
import * as fs from 'fs';
import { CLASS_KINDS, Kind, Sym, extractSymbols, isIndexable } from './languages';
import { hasMatch, parseQualified, score } from '../fuzzy';

export { parseQualified };
import { listFiles } from '../fileList';
import { excludedGlobs } from '../types';

/** Bump whenever the parser changes so stale caches are rebuilt. */
const PARSER_VERSION = 3;
const CACHE_FILE = 'symbol-index.json';
const MAX_FILE_BYTES = 1_500_000;
const BATCH = 48;

interface FileRec {
  mtime: number;
  size: number;
  project: boolean;
  syms: Sym[];
}

export interface IndexEntry {
  name: string;
  nameLower: string;
  kind: Kind;
  container?: string;
  key: string;
  line: number;
  col: number;
  project: boolean;
  isClass: boolean;
}

export interface IndexHit {
  entry: IndexEntry;
  score: number;
}

/** Turn a simple glob (**, *, ?, {a,b}) into a regex over a relative path. */
function globToRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',') re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  // A folder pattern also excludes everything below it.
  return new RegExp(`^${re}(?:/.*)?$`);
}

/**
 * PhpStorm-style code index: every class, interface, trait, enum, function,
 * method, constant and property in the workspace, kept in memory, cached on
 * disk per workspace and updated incrementally as files change.
 */
export class SymbolIndex implements vscode.Disposable {
  private readonly files = new Map<string, FileRec>();
  private flat: IndexEntry[] | undefined;
  private queue: Promise<void> = Promise.resolve();
  private nonProjectIndexed = false;
  private progress: { done: number; total: number } | undefined;
  private saveTimer: NodeJS.Timeout | undefined;
  private changeTimer: NodeJS.Timeout | undefined;
  private readonly pending = new Map<string, vscode.Uri | null>();
  private pendingTimer: NodeJS.Timeout | undefined;

  private readonly emitter = new vscode.EventEmitter<void>();
  /** Fires (throttled) whenever results may have changed. */
  readonly onDidChange = this.emitter.event;

  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -100);
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly storage: vscode.Uri | undefined) {
    this.status.name = 'Search Everywhere Indexing';
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    this.disposables.push(
      this.status,
      this.emitter,
      watcher,
      watcher.onDidCreate((u) => this.enqueue(u, u)),
      watcher.onDidChange((u) => this.enqueue(u, u)),
      watcher.onDidDelete((u) => this.enqueue(u, null)),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.rebuild(false)),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('searchEverywhere.index.exclude') ||
          e.affectsConfiguration('files.exclude') ||
          e.affectsConfiguration('search.exclude')
        ) {
          this.rebuild(false);
        }
      }),
    );
  }

  // ------------------------------------------------------------ lifecycle

  async start() {
    await this.loadCache();
    this.markChanged();
    this.schedule(() => this.indexScope(false));
  }

  /** Index vendor/ & co. the first time the user asks for non-project items. */
  ensureNonProject() {
    if (this.nonProjectIndexed) return;
    this.nonProjectIndexed = true;
    this.schedule(() => this.indexScope(true));
  }

  rebuild(clear: boolean) {
    if (clear) {
      this.files.clear();
      this.markChanged();
    }
    const withNonProject = this.nonProjectIndexed;
    this.schedule(() => this.indexScope(false));
    if (withNonProject) this.schedule(() => this.indexScope(true));
  }

  get isIndexing(): boolean {
    return this.progress !== undefined;
  }

  get progressText(): string {
    if (!this.progress) return '';
    return `Indexing… ${this.progress.done.toLocaleString()} / ${this.progress.total.toLocaleString()} files`;
  }

  get fileCount(): number {
    return this.files.size;
  }

  private schedule(task: () => Promise<void>) {
    this.queue = this.queue.then(task).catch((err) => console.error('[search-everywhere] indexing failed', err));
  }

  private excludes(): string[] {
    return vscode.workspace.getConfiguration('searchEverywhere').get<string[]>('index.exclude', []);
  }

  private async indexScope(nonProject: boolean) {
    const uris = (await listFiles(nonProject, this.excludes())).filter((u) => isIndexable(u.path));
    const seen = new Set<string>();
    const todo: vscode.Uri[] = [];
    for (const u of uris) {
      const key = u.toString();
      const rec = this.files.get(key);
      // The non-project pass lists everything: leave project files to the project pass.
      if (nonProject && rec?.project) continue;
      seen.add(key);
      todo.push(u);
    }
    // Drop files that left this scope (deleted, newly ignored, ...).
    for (const [key, rec] of this.files) {
      if (rec.project === !nonProject && !seen.has(key)) this.files.delete(key);
    }

    this.progress = { done: 0, total: todo.length };
    this.updateStatus();
    let changed = 0;
    for (let i = 0; i < todo.length; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      const results = await Promise.all(batch.map((u) => this.indexFile(u, !nonProject)));
      changed += results.filter(Boolean).length;
      this.progress.done = Math.min(todo.length, i + BATCH);
      if (i % (BATCH * 20) === 0) {
        this.updateStatus();
        if (changed) this.markChanged();
      }
      await new Promise((r) => setImmediate(r)); // keep the extension host responsive
    }
    this.progress = undefined;
    this.updateStatus();
    this.markChanged();
    if (changed) this.scheduleSave();
  }

  /** Returns true when the file's symbols changed. */
  private async indexFile(uri: vscode.Uri, project: boolean): Promise<boolean> {
    const key = uri.toString();
    try {
      const st = await fs.promises.stat(uri.fsPath);
      if (!st.isFile()) return false;
      const rec = this.files.get(key);
      if (rec && rec.mtime === st.mtimeMs && rec.size === st.size) {
        rec.project = project;
        return false;
      }
      if (st.size > MAX_FILE_BYTES) {
        this.files.set(key, { mtime: st.mtimeMs, size: st.size, project, syms: [] });
        return false;
      }
      const text = await fs.promises.readFile(uri.fsPath, 'utf8');
      this.files.set(key, { mtime: st.mtimeMs, size: st.size, project, syms: extractSymbols(uri.path, text) });
      return true;
    } catch {
      return this.files.delete(key);
    }
  }

  // ------------------------------------------------------------ live updates

  private enqueue(uri: vscode.Uri, value: vscode.Uri | null) {
    if (uri.scheme !== 'file') return;
    this.pending.set(uri.toString(), value);
    clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => this.flushPending(), 300);
  }

  private flushPending() {
    const work = [...this.pending.entries()];
    this.pending.clear();
    this.schedule(async () => {
      let changed = false;
      for (const [key, uri] of work) {
        if (uri === null) {
          // File or whole folder deleted.
          for (const k of [...this.files.keys()]) {
            if (k === key || k.startsWith(key + '/')) changed = this.files.delete(k) || changed;
          }
          continue;
        }
        if (!isIndexable(uri.path)) continue;
        const existing = this.files.get(key);
        const project = existing?.project ?? this.isProjectPath(uri);
        if (project === undefined) continue;
        changed = (await this.indexFile(uri, project)) || changed;
      }
      if (changed) {
        this.markChanged();
        this.scheduleSave();
      }
    });
  }

  /** Scope for a new file: project, non-project, or undefined = don't index. */
  private isProjectPath(uri: vscode.Uri): boolean | undefined {
    const rel = vscode.workspace.asRelativePath(uri, false);
    const matches = (globs: string[]) => globs.some((g) => globToRegex(g).test(rel));
    if (matches(this.excludes())) return undefined;
    if (matches(excludedGlobs())) return this.nonProjectIndexed ? false : undefined;
    return true;
  }

  private markChanged() {
    this.flat = undefined;
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      this.emitter.fire();
    }, this.progress ? 800 : 150);
  }

  private updateStatus() {
    if (this.progress) {
      this.status.text = `$(sync~spin) ${this.progressText}`;
      this.status.tooltip = 'Search Everywhere is indexing classes and symbols';
      this.status.show();
    } else {
      this.status.hide();
    }
  }

  // ------------------------------------------------------------ persistence

  private async loadCache() {
    if (!this.storage) return;
    try {
      const raw = await fs.promises.readFile(vscode.Uri.joinPath(this.storage, CACHE_FILE).fsPath, 'utf8');
      const data = JSON.parse(raw);
      if (data.v !== PARSER_VERSION) return;
      for (const [key, mtime, size, project, syms] of data.files as [string, number, number, number, [string, number, number, number, string?][]][]) {
        this.files.set(key, {
          mtime,
          size,
          project: project === 1,
          syms: syms.map(([name, kind, line, col, container]) => ({ name, kind, line, col, container: container || undefined })),
        });
      }
    } catch {
      /* no cache yet */
    }
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), 3000);
  }

  private async save() {
    if (!this.storage) return;
    const files: unknown[] = [];
    for (const [key, r] of this.files) {
      files.push([key, r.mtime, r.size, r.project ? 1 : 0, r.syms.map((s) => (s.container ? [s.name, s.kind, s.line, s.col, s.container] : [s.name, s.kind, s.line, s.col]))]);
    }
    try {
      await fs.promises.mkdir(this.storage.fsPath, { recursive: true });
      const target = vscode.Uri.joinPath(this.storage, CACHE_FILE).fsPath;
      await fs.promises.writeFile(target + '.tmp', JSON.stringify({ v: PARSER_VERSION, files }));
      await fs.promises.rename(target + '.tmp', target);
    } catch (err) {
      console.error('[search-everywhere] could not save index', err);
    }
  }

  // ------------------------------------------------------------ search

  private entries(): IndexEntry[] {
    if (this.flat) return this.flat;
    const out: IndexEntry[] = [];
    for (const [key, rec] of this.files) {
      for (const s of rec.syms) {
        out.push({
          name: s.name,
          nameLower: s.name.toLowerCase(),
          kind: s.kind,
          container: s.container,
          key,
          line: s.line,
          col: s.col,
          project: rec.project,
          isClass: CLASS_KINDS.has(s.kind),
        });
      }
    }
    this.flat = out;
    return out;
  }

  /**
   * Find classes or other symbols. Supports qualified queries like
   * `Invoice::check`, `Invoice.check`, `Invoice->check`, `Invoice#check` and
   * namespaces `Services\Billing`.
   */
  search(query: string, opts: { classes: boolean; includeNonProject: boolean; limit: number }): IndexHit[] {
    const q = parseQualified(query, opts.classes);
    const hits = this.searchParsed(q, opts);
    // `config.app` or `user.name` may not be qualified at all: fall back to one name.
    if (hits.length === 0 && q.container) return this.searchParsed({ member: q.container + q.member }, opts);
    return hits;
  }

  private searchParsed(q: { container?: string; member: string }, opts: { classes: boolean; includeNonProject: boolean; limit: number }): IndexHit[] {
    if (!q.member) return [];
    const memberLower = q.member.toLowerCase();
    const hits: IndexHit[] = [];
    for (const e of this.entries()) {
      if (e.isClass !== opts.classes) continue;
      if (!opts.includeNonProject && !e.project) continue;
      if (!hasMatch(memberLower, e.nameLower)) continue;
      let s = score(q.member, e.name);
      if (s === undefined) continue;
      if (q.container !== undefined) {
        const cs = e.container ? score(q.container, e.container.split(/[\\.]/).pop()!) ?? score(q.container, e.container) : undefined;
        if (cs === undefined) continue;
        s += cs * 0.5;
      }
      if (e.project) s += 0.05;
      hits.push({ entry: e, score: s });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, opts.limit);
  }

  dispose() {
    clearTimeout(this.pendingTimer);
    clearTimeout(this.changeTimer);
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      void this.save();
    }
    this.disposables.forEach((d) => d.dispose());
  }
}
