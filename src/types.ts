import * as vscode from 'vscode';

export type TabId = 'all' | 'classes' | 'files' | 'symbols' | 'actions' | 'text';

export const TABS: { id: TabId; label: string; placeholder: string }[] = [
  { id: 'all', label: 'All', placeholder: 'Search everywhere — classes, files, symbols, actions (Tab to switch)' },
  { id: 'classes', label: 'Classes', placeholder: 'Class, interface, trait or enum name (CamelHumps: UPC)' },
  { id: 'files', label: 'Files', placeholder: 'File name or path (Invoice.php:42, models/invoice)' },
  { id: 'symbols', label: 'Symbols', placeholder: 'Method, function, constant or property name' },
  { id: 'actions', label: 'Actions', placeholder: 'Action or command name' },
  { id: 'text', label: 'Text', placeholder: 'Text to find in files' },
];

export interface OpenOptions {
  split: boolean;
  line?: number;
  column?: number;
}

export interface SeItem extends vscode.QuickPickItem {
  /** What happens when the item is accepted. */
  run?: (opts: OpenOptions) => Thenable<unknown> | void;
  /** "… more" rows in the All tab jump to a tab instead. */
  switchTo?: TabId;
  /** Items that can be opened in a split get the split button. */
  uri?: vscode.Uri;
  /** "Search in Command Palette" row: shown in Actions, hidden in All. */
  fallback?: boolean;
}

export interface SearchContext {
  /** Query with any `:line:col` suffix removed. */
  query: string;
  /** What the user typed, untouched (Text search). */
  raw: string;
  /** Lower-cased, wildcard-free pattern for the fuzzy matcher. */
  pattern: string;
  includeNonProject: boolean;
  limit: number;
}

export const SPLIT_BUTTON: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon('split-horizontal'),
  tooltip: 'Open In Right Split (Shift+Enter)',
};

export async function openLocation(uri: vscode.Uri, opts: OpenOptions, range?: vscode.Range): Promise<void> {
  let selection = range;
  if (opts.line !== undefined) {
    const pos = new vscode.Position(opts.line - 1, (opts.column ?? 1) - 1);
    selection = new vscode.Range(pos, pos);
  }
  await vscode.window.showTextDocument(uri, {
    preview: false,
    viewColumn: opts.split ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
    selection: selection ? new vscode.Range(selection.start, selection.start) : undefined,
  }).then(
    (editor) => {
      if (selection) editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    },
    // Binary files (images, etc.) can't be opened as text: let the editor pick a viewer.
    () => vscode.commands.executeCommand('vscode.open', uri, opts.split ? vscode.ViewColumn.Beside : undefined),
  );
}

export function relativeDir(uri: vscode.Uri): string {
  const rel = vscode.workspace.asRelativePath(uri, (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
  const idx = rel.lastIndexOf('/');
  return idx === -1 ? '' : rel.slice(0, idx);
}

/** Glob patterns PhpStorm would treat as "non-project" (search.exclude + files.exclude). */
export function excludedGlobs(): string[] {
  const out: string[] = [];
  for (const section of ['files.exclude', 'search.exclude']) {
    const cfg = vscode.workspace.getConfiguration().get<Record<string, unknown>>(section) ?? {};
    for (const [glob, enabled] of Object.entries(cfg)) {
      if (enabled === true && !out.includes(glob)) out.push(glob);
    }
  }
  return out;
}

export function topK<T>(items: T[], k: number, scoreOf: (t: T) => number): T[] {
  return items.sort((a, b) => scoreOf(b) - scoreOf(a)).slice(0, k);
}
