import * as vscode from 'vscode';
import { normalizePattern, parseLineSuffix } from './fuzzy';
import { SearchContext, SeItem, SPLIT_BUTTON, TABS, TabId } from './types';
import { FilesProvider, RecentFiles } from './providers/files';
import { SymbolsProvider } from './providers/symbols';
import { ActionsProvider, commandPaletteFallback } from './providers/actions';
import { TextProvider } from './providers/text';
import { SymbolIndex } from './indexer/symbolIndex';

const CONTEXT_KEY = 'searchEverywhere.visible';
const SEPARATOR = vscode.QuickPickItemKind.Separator;

/** Debounce per tab: in-memory sources are instant, language servers / ripgrep are not. */
const DELAY: Record<TabId, number> = { all: 60, classes: 120, files: 0, symbols: 120, actions: 0, text: 220 };

export class SearchEverywhere implements vscode.Disposable {
  private qp: vscode.QuickPick<SeItem> | undefined;
  private tab: TabId = 'all';
  private includeNonProject = false;
  private seq = 0;
  private timer: NodeJS.Timeout | undefined;

  private readonly recent: RecentFiles;
  private readonly files: FilesProvider;
  private readonly symbols: SymbolsProvider;
  readonly index: SymbolIndex;
  private readonly actions = new ActionsProvider();
  private readonly text = new TextProvider();

  constructor(context: vscode.ExtensionContext) {
    this.recent = new RecentFiles(context.workspaceState);
    this.files = new FilesProvider(this.recent);
    this.index = new SymbolIndex(context.storageUri);
    this.symbols = new SymbolsProvider(this.index, this.files);
    void this.index.start();
    // Results stream in while the index is being built or updated.
    this.index.onDidChange(() => {
      if (this.qp && this.qp.value && ['all', 'classes', 'symbols'].includes(this.tab)) this.search();
    });
  }

  /** Open on a tab. Pressing the shortcut again while open behaves like PhpStorm. */
  show(tab: TabId) {
    if (this.qp) {
      if (tab === this.tab) {
        // Double-Shift twice toggles "Include non-project items".
        this.toggleNonProject();
      } else {
        this.switchTab(tab);
      }
      return;
    }

    this.tab = tab;
    const qp = vscode.window.createQuickPick<SeItem>();
    this.qp = qp;
    qp.matchOnDescription = false;
    qp.matchOnDetail = false;
    try {
      // Proposed API (quickPickSortByLabel): keeps our ranking and group
      // separators instead of letting the editor re-sort by its own fuzzy score.
      (qp as any).sortByLabel = false;
    } catch {
      /* proposal not enabled: results still work, ordering is the editor's */
    }

    const selected = this.selectedText();
    qp.value = selected ?? '';
    this.render();

    qp.onDidChangeValue(() => this.schedule());
    qp.onDidAccept(() => this.accept(false));
    qp.onDidTriggerItemButton((e) => {
      if (e.button === SPLIT_BUTTON) this.accept(true, e.item);
    });
    qp.onDidTriggerButton((b) => {
      const id = (b as any).id as string | undefined;
      if (id === 'nonProject') this.toggleNonProject();
      else if (id === 'prev') this.cycle(-1);
      else if (id === 'next') this.cycle(1);
    });
    qp.onDidHide(() => {
      this.text.cancel();
      clearTimeout(this.timer);
      void vscode.commands.executeCommand('setContext', CONTEXT_KEY, false);
      qp.dispose();
      if (this.qp === qp) this.qp = undefined;
    });

    void vscode.commands.executeCommand('setContext', CONTEXT_KEY, true);
    qp.show();
    this.search();
  }

  cycle(delta: number) {
    const i = TABS.findIndex((t) => t.id === this.tab);
    this.switchTab(TABS[(i + delta + TABS.length) % TABS.length].id);
  }

  switchTab(tab: TabId) {
    if (!this.qp || tab === this.tab) return;
    this.tab = tab;
    this.render();
    this.search();
  }

  toggleNonProject() {
    this.includeNonProject = !this.includeNonProject;
    this.render();
    this.search();
  }

  openActiveInSplit() {
    void this.accept(true);
  }

  // ---------------------------------------------------------------- render

  private render() {
    const qp = this.qp;
    if (!qp) return;
    const tab = TABS.find((t) => t.id === this.tab)!;
    // QuickPick has no tab widget, so the title doubles as a tab strip.
    qp.title = TABS.map((t) => (t.id === this.tab ? `【${t.label}】` : t.label)).join('   ');
    qp.placeholder = tab.placeholder;
    qp.buttons = [
      { iconPath: new vscode.ThemeIcon('arrow-left'), tooltip: 'Previous tab (Shift+Tab)', id: 'prev' } as vscode.QuickInputButton,
      { iconPath: new vscode.ThemeIcon('arrow-right'), tooltip: 'Next tab (Tab)', id: 'next' } as vscode.QuickInputButton,
      {
        iconPath: new vscode.ThemeIcon(this.includeNonProject ? 'pass-filled' : 'circle-large-outline'),
        tooltip: `Include non-project items: ${this.includeNonProject ? 'ON' : 'OFF'} (Alt+N, or press Shift twice again)`,
        id: 'nonProject',
      } as vscode.QuickInputButton,
    ];
  }

  // ---------------------------------------------------------------- search

  private schedule() {
    clearTimeout(this.timer);
    const delay = DELAY[this.tab];
    if (delay === 0) this.search();
    else this.timer = setTimeout(() => this.search(), delay);
  }

  private context(limit: number): SearchContext {
    const raw = (this.qp?.value ?? '').trim();
    const query = parseLineSuffix(raw).query.trim();
    return { query, raw, pattern: normalizePattern(query), includeNonProject: this.includeNonProject, limit };
  }

  private async search() {
    const qp = this.qp;
    if (!qp) return;
    const seq = ++this.seq;
    const tab = this.tab;
    const cfg = vscode.workspace.getConfiguration('searchEverywhere');
    const isCurrent = () => this.qp === qp && seq === this.seq && tab === this.tab;

    qp.busy = true;
    try {
      if (tab === 'all') {
        await this.searchAll(this.context(cfg.get('maxResultsPerGroup', 6)), isCurrent);
      } else {
        const ctx = this.context(cfg.get('maxResults', 100));
        const items = await this.searchTab(tab, ctx);
        if (!isCurrent()) return;
        const indexing = (tab === 'classes' || tab === 'symbols') && ctx.pattern ? this.indexingItem() : undefined;
        if (indexing) this.setItems([...items, indexing]);
        else this.setItems(items.length ? items : [emptyItem(tab, ctx)]);
      }
    } finally {
      if (isCurrent()) qp.busy = false;
    }
  }

  private searchTab(tab: TabId, ctx: SearchContext): Promise<SeItem[]> {
    switch (tab) {
      case 'files':
        return this.files.search(ctx);
      case 'classes':
      case 'symbols':
        return this.symbols.search(ctx, tab);
      case 'actions':
        return this.actions.search(ctx);
      case 'text':
        return this.text.search(ctx);
      default:
        return Promise.resolve([]);
    }
  }

  /**
   * All tab: groups appear as soon as each source answers, in PhpStorm's
   * order (Classes, Files, Symbols, Actions), each capped with a "… more" row.
   */
  private async searchAll(ctx: SearchContext, isCurrent: () => boolean) {
    if (!ctx.pattern) {
      const recent = await this.files.search({ ...ctx, limit: 30 });
      if (isCurrent()) this.setItems(recent.length ? [sep('Recent Files'), ...recent] : [emptyItem('all', ctx)]);
      return;
    }

    const order: TabId[] = ['classes', 'files', 'symbols', 'actions', 'text'];
    const results = new Map<TabId, SeItem[]>();
    const probe = { ...ctx, limit: ctx.limit + 1 }; // one extra to know if "… more" applies

    const publish = () => {
      if (!isCurrent()) return;
      const out: SeItem[] = [];
      for (const id of order) {
        const items = results.get(id);
        if (!items?.length) continue;
        const label = TABS.find((t) => t.id === id)!.label;
        out.push(sep(label), ...items.slice(0, ctx.limit));
        if (items.length > ctx.limit) out.push(moreItem(id));
      }
      const indexing = this.indexingItem();
      if (indexing) out.push(indexing);
      if (out.length === 0 && results.size === order.length) {
        out.push(emptyItem('all', ctx));
      }
      if (out.length) this.setItems(out);
    };

    await Promise.all(
      order.map(async (id) => {
        if (id === 'text' && ctx.raw.length < 3) return void results.set(id, []);
        let items = await this.searchTab(id, probe).catch(() => [] as SeItem[]);
        if (id === 'actions') items = items.filter((i) => !i.fallback);
        results.set(id, items);
        publish();
      }),
    );
  }

  private indexingItem(): SeItem | undefined {
    if (!this.index.isIndexing) return undefined;
    return { label: `$(sync~spin) ${this.index.progressText} — results may be incomplete`, alwaysShow: true };
  }

  private setItems(items: SeItem[]) {
    if (!this.qp) return;
    this.qp.items = items;
    const first = items.find((i) => i.kind !== SEPARATOR);
    if (first) this.qp.activeItems = [first];
  }

  // ---------------------------------------------------------------- accept

  private async accept(split: boolean, item?: SeItem) {
    const qp = this.qp;
    if (!qp) return;
    item ??= qp.activeItems[0];
    if (!item) return;

    if (item.switchTo) {
      this.switchTab(item.switchTo);
      return;
    }
    if (!item.run) return;

    const { line, column } = parseLineSuffix(qp.value);
    qp.hide();
    try {
      await item.run({ split, line, column });
    } catch (err) {
      vscode.window.showErrorMessage(`Search Everywhere: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private selectedText(): string | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty || !editor.selection.isSingleLine) return undefined;
    const text = editor.document.getText(editor.selection).trim();
    return text.length > 0 && text.length <= 200 ? text : undefined;
  }

  dispose() {
    this.qp?.dispose();
    this.files.dispose();
    this.recent.dispose();
    this.actions.dispose();
    this.text.dispose();
    this.index.dispose();
  }
}

function sep(label: string): SeItem {
  return { label, kind: SEPARATOR };
}

function moreItem(tab: TabId): SeItem {
  return {
    label: `… more ${TABS.find((t) => t.id === tab)!.label.toLowerCase()}`,
    iconPath: new vscode.ThemeIcon('ellipsis'),
    alwaysShow: true,
    switchTo: tab,
  };
}

function emptyItem(tab: TabId, ctx: SearchContext): SeItem {
  if (!ctx.pattern) {
    const hint: Record<TabId, string> = {
      all: 'Start typing to search everywhere',
      classes: 'Type a class name',
      files: 'Type a file name',
      symbols: 'Type a symbol name',
      actions: 'Type an action name',
      text: 'Type at least a few characters',
    };
    return { label: hint[tab], alwaysShow: true };
  }
  if (tab === 'actions' || tab === 'all') return commandPaletteFallback(ctx.query);
  const scope = ctx.includeNonProject ? '' : ' — press Alt+N to include non-project items';
  const lsp = tab === 'classes' || tab === 'symbols' ? ' (needs a language server, e.g. Intelephense for PHP)' : '';
  return { label: `Nothing found${lsp}${scope}`, alwaysShow: true };
}
