import * as vscode from 'vscode';
import * as path from 'path';
import { hasMatch, scoreFile } from '../fuzzy';
import { SearchContext, SeItem, SPLIT_BUTTON, excludedGlobs, openLocation, relativeDir } from '../types';

interface FileEntry {
  uri: vscode.Uri;
  key: string;
  base: string;
  baseLower: string;
  rel: string;
  relLower: string;
}

const MAX_FILES = 300_000;

function toEntry(uri: vscode.Uri): FileEntry {
  const rel = vscode.workspace.asRelativePath(uri, (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
  const base = path.posix.basename(uri.path);
  return { uri, key: uri.toString(), base, baseLower: base.toLowerCase(), rel, relLower: rel.toLowerCase() };
}

/**
 * Two lazily-built indexes: "project" (honours files.exclude + search.exclude,
 * so vendor/ and node_modules/ are left out) and "all" (files.exclude only),
 * mirroring PhpStorm's "Include non-project items" checkbox.
 */
class FileIndex {
  private entries: Map<string, FileEntry> | undefined;
  private building: Promise<Map<string, FileEntry>> | undefined;

  constructor(private readonly includeNonProject: boolean) {}

  get(): Promise<Map<string, FileEntry>> {
    if (this.entries) return Promise.resolve(this.entries);
    if (!this.building) {
      this.building = this.build().then((m) => {
        this.entries = m;
        this.building = undefined;
        return m;
      });
    }
    return this.building;
  }

  isReady(): boolean {
    return this.entries !== undefined;
  }

  has(uri: vscode.Uri): boolean | undefined {
    return this.entries ? this.entries.has(uri.toString()) : undefined;
  }

  private async build(): Promise<Map<string, FileEntry>> {
    let exclude: string | undefined;
    if (!this.includeNonProject) {
      const globs = excludedGlobs();
      exclude = globs.length ? `{${globs.join(',')}}` : undefined;
    }
    const uris = await vscode.workspace.findFiles('**/*', exclude, MAX_FILES);
    const map = new Map<string, FileEntry>();
    for (const uri of uris) map.set(uri.toString(), toEntry(uri));
    return map;
  }

  add(uri: vscode.Uri) {
    // A new file inside an excluded folder would slip in here; the periodic
    // rebuild on config change corrects that, and it is harmless meanwhile.
    this.entries?.set(uri.toString(), toEntry(uri));
  }

  remove(uri: vscode.Uri) {
    if (!this.entries) return;
    const prefix = uri.toString();
    this.entries.delete(prefix);
    // Folder deleted: drop everything beneath it.
    for (const key of this.entries.keys()) if (key.startsWith(prefix + '/')) this.entries.delete(key);
  }

  reset() {
    this.entries = undefined;
    this.building = undefined;
  }
}

export class FilesProvider implements vscode.Disposable {
  private readonly project = new FileIndex(false);
  private readonly all = new FileIndex(true);
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly recent: RecentFiles) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    this.disposables.push(
      watcher,
      watcher.onDidCreate((u) => {
        this.project.add(u);
        this.all.add(u);
      }),
      watcher.onDidDelete((u) => {
        this.project.remove(u);
        this.all.remove(u);
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.resetAll()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('files.exclude') || e.affectsConfiguration('search.exclude')) this.resetAll();
      }),
    );
    // Warm the project index in the background so the first search is instant.
    void this.project.get();
  }

  private resetAll() {
    this.project.reset();
    this.all.reset();
    void this.project.get();
  }

  /** Whether a file belongs to the project scope (undefined while indexing). */
  isProjectFile(uri: vscode.Uri): boolean | undefined {
    return this.project.has(uri);
  }

  async search(ctx: SearchContext): Promise<SeItem[]> {
    if (!ctx.pattern) return this.recentItems(ctx.limit);
    const index = await (ctx.includeNonProject ? this.all : this.project).get();
    const recentRank = this.recent.rankMap();
    const scored: { e: FileEntry; s: number }[] = [];
    for (const e of index.values()) {
      if (!hasMatch(ctx.pattern, e.relLower)) continue; // cheap pre-filter before DP scoring
      let s = scoreFile(ctx.pattern, ctx.query, e.base, e.rel);
      if (s === undefined) continue;
      const r = recentRank.get(e.key);
      if (r !== undefined) s += 0.5 * (1 - r / 50); // recently opened files float up, like PhpStorm
      scored.push({ e, s });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, ctx.limit).map(({ e }) => fileItem(e.uri, e.base));
  }

  private recentItems(limit: number): SeItem[] {
    const active = vscode.window.activeTextEditor?.document.uri.toString();
    return this.recent
      .list()
      .filter((u) => u.toString() !== active)
      .slice(0, limit)
      .map((u) => fileItem(u, path.posix.basename(u.path)));
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}

export function fileItem(uri: vscode.Uri, base: string): SeItem {
  return {
    label: base,
    description: relativeDir(uri),
    iconPath: new vscode.ThemeIcon(fileIcon(base)),
    alwaysShow: true,
    buttons: [SPLIT_BUTTON],
    uri,
    run: (opts) => openLocation(uri, opts),
  };
}

function fileIcon(base: string): string {
  const ext = path.extname(base).toLowerCase();
  if (base.endsWith('.blade.php')) return 'code';
  if (['.php', '.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rb', '.java', '.kt', '.rs', '.cs', '.dart', '.swift'].includes(ext)) return 'file-code';
  if (['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico'].includes(ext)) return 'file-media';
  if (['.json', '.yml', '.yaml', '.xml', '.toml', '.env', '.ini', '.lock'].includes(ext)) return 'settings';
  if (['.md', '.txt'].includes(ext)) return 'markdown';
  return 'file';
}

/** Most-recently-used files, persisted per workspace. */
export class RecentFiles implements vscode.Disposable {
  private static readonly KEY = 'searchEverywhere.recentFiles';
  private static readonly MAX = 50;
  private uris: string[];
  private readonly sub: vscode.Disposable;

  constructor(private readonly state: vscode.Memento) {
    this.uris = state.get<string[]>(RecentFiles.KEY, []);
    this.sub = vscode.window.onDidChangeActiveTextEditor((e) => {
      if (e && e.document.uri.scheme === 'file') this.touch(e.document.uri);
    });
    const current = vscode.window.activeTextEditor?.document.uri;
    if (current?.scheme === 'file') this.touch(current);
  }

  touch(uri: vscode.Uri) {
    const key = uri.toString();
    this.uris = [key, ...this.uris.filter((u) => u !== key)].slice(0, RecentFiles.MAX);
    void this.state.update(RecentFiles.KEY, this.uris);
  }

  list(): vscode.Uri[] {
    return this.uris.map((u) => vscode.Uri.parse(u));
  }

  rankMap(): Map<string, number> {
    return new Map(this.uris.map((u, i) => [u, i]));
  }

  dispose() {
    this.sub.dispose();
  }
}
