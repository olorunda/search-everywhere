import * as vscode from 'vscode';
import { score } from '../fuzzy';
import { SearchContext, SeItem, SPLIT_BUTTON, openLocation } from '../types';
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

/**
 * Classes and Symbols tabs. Delegates to the language server's workspace
 * symbol provider (Intelephense / PHP Tools for PHP, tsserver for TS, ...),
 * then re-ranks with the PhpStorm-style matcher and applies project scope.
 */
export class SymbolsProvider {
  constructor(private readonly files: FilesProvider) {}

  async search(ctx: SearchContext, kind: 'classes' | 'symbols'): Promise<SeItem[]> {
    if (!ctx.pattern) return [];
    let symbols: vscode.SymbolInformation[] | undefined;
    try {
      symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
        'vscode.executeWorkspaceSymbolProvider',
        ctx.query.replace(/[\s*]+/g, ''),
      );
    } catch {
      return [];
    }
    if (!symbols?.length) return [];

    const seen = new Set<string>();
    const scored: { sym: vscode.SymbolInformation; s: number }[] = [];
    for (const sym of symbols) {
      const isClass = CLASS_KINDS.has(sym.kind);
      if (kind === 'classes' ? !isClass : isClass) continue;
      const uri = sym.location.uri;
      if (!ctx.includeNonProject && this.files.isProjectFile(uri) === false) continue;
      const name = sym.name.replace(/^\$/, '');
      const s = score(ctx.pattern, name);
      if (s === undefined) continue;
      const key = `${sym.name}|${uri.toString()}|${sym.location.range?.start.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      scored.push({ sym, s });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, ctx.limit).map(({ sym }) => symbolItem(sym));
  }
}

function symbolItem(sym: vscode.SymbolInformation): SeItem {
  const { uri, range } = sym.location;
  const container = sym.containerName ? `${sym.containerName}  ` : '';
  return {
    label: sym.name,
    description: `${container}${vscode.workspace.asRelativePath(uri)}`,
    iconPath: new vscode.ThemeIcon(ICONS[sym.kind] ?? 'symbol-misc'),
    alwaysShow: true,
    buttons: [SPLIT_BUTTON],
    uri,
    run: (opts) => openLocation(uri, opts, range),
  };
}
