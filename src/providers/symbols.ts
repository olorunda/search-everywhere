import * as vscode from 'vscode';
import { score } from '../fuzzy';
import { SearchContext, SeItem, SPLIT_BUTTON, openLocation } from '../types';
import { SymbolIndex, parseQualified } from '../indexer/symbolIndex';
import { FilesProvider } from './files';

const K = vscode.SymbolKind;
const CLASS_KINDS = new Set([K.Class, K.Interface, K.Enum, K.Struct]);

const ICONS: Partial<Record<vscode.SymbolKind, string>> = {
  [K.Class]: 'symbol-class',
  [K.Interface]: 'symbol-interface',
  [K.Enum]: 'symbol-enum',
  [K.Struct]: 'symbol-struct',
  [K.Method]: 'symbol-method',
  [K.Function]: 'symbol-function',
  [K.Constructor]: 'symbol-method',
  [K.Property]: 'symbol-property',
  [K.Field]: 'symbol-field',
  [K.Constant]: 'symbol-constant',
  [K.Variable]: 'symbol-variable',
  [K.EnumMember]: 'symbol-enum-member',
  [K.Namespace]: 'symbol-namespace',
  [K.Module]: 'symbol-module',
  [K.Event]: 'symbol-event',
};

const LSP_TIMEOUT_MS = 350;

interface Hit {
  name: string;
  kind: vscode.SymbolKind;
  container?: string;
  uri: vscode.Uri;
  range?: vscode.Range;
  score: number;
}

/**
 * Classes and Symbols tabs. The extension's own code index is the primary
 * source, so it works with no language server installed. When a language
 * server does answer quickly, its results are merged in.
 */
export class SymbolsProvider {
  constructor(
    private readonly index: SymbolIndex,
    private readonly files: FilesProvider,
  ) {}

  async search(ctx: SearchContext, kind: 'classes' | 'symbols'): Promise<SeItem[]> {
    if (!ctx.pattern) return [];
    const classes = kind === 'classes';
    if (ctx.includeNonProject) this.index.ensureNonProject();

    const lsp = this.fromLanguageServer(ctx, classes);
    const hits: Hit[] = this.index
      .search(ctx.query, { classes, includeNonProject: ctx.includeNonProject, limit: ctx.limit * 2 })
      .map(({ entry, score }) => {
        const uri = vscode.Uri.parse(entry.key);
        const pos = new vscode.Position(entry.line, entry.col);
        return { name: entry.name, kind: entry.kind as number, container: entry.container, uri, range: new vscode.Range(pos, pos), score };
      });

    const seen = new Set(hits.map((h) => `${h.uri.toString()}|${h.range?.start.line}`));
    for (const h of await lsp) {
      const key = `${h.uri.toString()}|${h.range?.start.line}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push(h);
      }
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, ctx.limit).map(symbolItem);
  }

  /** Language-server results, or nothing if it is missing or slow. */
  private async fromLanguageServer(ctx: SearchContext, classes: boolean): Promise<Hit[]> {
    if (!vscode.workspace.getConfiguration('searchEverywhere').get<boolean>('useLanguageServer', true)) return [];
    const q = parseQualified(ctx.query, classes);
    if (!q.member) return [];
    const request = Promise.resolve(
      vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', q.member),
    ).catch(() => undefined);
    const symbols = await Promise.race([request, new Promise<undefined>((r) => setTimeout(() => r(undefined), LSP_TIMEOUT_MS))]);
    if (!symbols?.length) return [];

    const out: Hit[] = [];
    for (const sym of symbols) {
      if (CLASS_KINDS.has(sym.kind) !== classes) continue;
      const uri = sym.location.uri;
      if (!ctx.includeNonProject && this.files.isProjectFile(uri) === false) continue;
      let s = score(q.member, sym.name.replace(/^\$/, ''));
      if (s === undefined) continue;
      if (q.container !== undefined) {
        const cs = sym.containerName ? score(q.container, sym.containerName.split(/[\\.]/).pop()!) : undefined;
        if (cs === undefined) continue;
        s += cs * 0.5;
      }
      out.push({ name: sym.name, kind: sym.kind, container: sym.containerName, uri, range: sym.location.range, score: s });
    }
    return out;
  }
}

function symbolItem(h: Hit): SeItem {
  const isPhpProperty = h.kind === K.Property && h.uri.path.endsWith('.php') && !h.name.startsWith('$');
  const where = vscode.workspace.asRelativePath(h.uri);
  return {
    label: isPhpProperty ? `$${h.name}` : h.name,
    description: h.container ? `${h.container}  ·  ${where}` : where,
    iconPath: new vscode.ThemeIcon(ICONS[h.kind] ?? 'symbol-misc'),
    alwaysShow: true,
    buttons: [SPLIT_BUTTON],
    uri: h.uri,
    run: (opts) => openLocation(h.uri, opts, h.range),
  };
}
