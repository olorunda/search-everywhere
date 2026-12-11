import * as vscode from 'vscode';
import { score } from '../fuzzy';
import { SearchContext, SeItem } from '../types';

interface ActionEntry {
  id: string;
  title: string;
  category?: string;
}

/**
 * The extension API exposes command ids but not the titles of built-in
 * commands, so we combine: (1) every extension's contributed commands, with
 * their real titles, and (2) a curated list of common built-ins. The last row
 * always hands the query to the native Command Palette as a fallback.
 */
const BUILT_INS: [string, string, string?][] = [
  ['workbench.action.files.save', 'Save', 'File'],
  ['workbench.action.files.saveAll', 'Save All', 'File'],
  ['workbench.action.files.newUntitledFile', 'New File', 'File'],
  ['workbench.action.files.openFile', 'Open File…', 'File'],
  ['workbench.action.files.openFolder', 'Open Folder…', 'File'],
  ['workbench.action.openRecent', 'Open Recent…', 'File'],
  ['workbench.action.closeActiveEditor', 'Close Editor', 'View'],
  ['workbench.action.closeAllEditors', 'Close All Editors', 'View'],
  ['workbench.action.closeOtherEditors', 'Close Other Editors', 'View'],
  ['workbench.action.reopenClosedEditor', 'Reopen Closed Editor', 'View'],
  ['workbench.action.splitEditorRight', 'Split Editor Right', 'View'],
  ['workbench.action.splitEditorDown', 'Split Editor Down', 'View'],
  ['workbench.action.toggleSidebarVisibility', 'Toggle Primary Side Bar', 'View'],
  ['workbench.action.togglePanel', 'Toggle Panel', 'View'],
  ['workbench.action.toggleZenMode', 'Toggle Zen Mode', 'View'],
  ['workbench.action.toggleFullScreen', 'Toggle Full Screen', 'View'],
  ['workbench.action.toggleMinimap', 'Toggle Minimap', 'View'],
  ['workbench.action.zoomIn', 'Zoom In', 'View'],
  ['workbench.action.zoomOut', 'Zoom Out', 'View'],
  ['workbench.action.zoomReset', 'Reset Zoom', 'View'],
  ['workbench.view.explorer', 'Show Explorer', 'View'],
  ['workbench.view.search', 'Show Search', 'View'],
  ['workbench.view.scm', 'Show Source Control', 'View'],
  ['workbench.view.debug', 'Show Run and Debug', 'View'],
  ['workbench.view.extensions', 'Show Extensions', 'View'],
  ['workbench.actions.view.problems', 'Show Problems', 'View'],
  ['workbench.action.terminal.new', 'Create New Terminal', 'Terminal'],
  ['workbench.action.terminal.toggleTerminal', 'Toggle Terminal', 'Terminal'],
  ['workbench.action.terminal.split', 'Split Terminal', 'Terminal'],
  ['workbench.action.findInFiles', 'Find in Files', 'Search'],
  ['workbench.action.replaceInFiles', 'Replace in Files', 'Search'],
  ['workbench.action.gotoLine', 'Go to Line/Column…', 'Go'],
  ['workbench.action.gotoSymbol', 'Go to Symbol in Editor…', 'Go'],
  ['workbench.action.showAllSymbols', 'Go to Symbol in Workspace…', 'Go'],
  ['workbench.action.navigateBack', 'Back', 'Go'],
  ['workbench.action.navigateForward', 'Forward', 'Go'],
  ['editor.action.revealDefinition', 'Go to Definition', 'Go'],
  ['editor.action.goToImplementation', 'Go to Implementations', 'Go'],
  ['editor.action.goToReferences', 'Go to References', 'Go'],
  ['references-view.findReferences', 'Find Usages', 'Go'],
  ['editor.action.formatDocument', 'Format Document (Reformat Code)', 'Code'],
  ['editor.action.organizeImports', 'Organize Imports (Optimize Imports)', 'Code'],
  ['editor.action.rename', 'Rename Symbol (Refactor)', 'Code'],
  ['editor.action.quickFix', 'Quick Fix… (Show Context Actions)', 'Code'],
  ['editor.action.refactor', 'Refactor…', 'Code'],
  ['editor.action.commentLine', 'Toggle Line Comment', 'Code'],
  ['editor.action.blockComment', 'Toggle Block Comment', 'Code'],
  ['editor.action.copyLinesDownAction', 'Duplicate Line (Copy Line Down)', 'Code'],
  ['editor.action.deleteLines', 'Delete Line', 'Code'],
  ['editor.action.moveLinesUpAction', 'Move Line Up', 'Code'],
  ['editor.action.moveLinesDownAction', 'Move Line Down', 'Code'],
  ['editor.action.transformToUppercase', 'Transform to Uppercase', 'Code'],
  ['editor.action.transformToLowercase', 'Transform to Lowercase', 'Code'],
  ['editor.action.triggerSuggest', 'Trigger Suggest (Basic Completion)', 'Code'],
  ['editor.action.triggerParameterHints', 'Parameter Info', 'Code'],
  ['editor.action.showHover', 'Show Hover (Quick Documentation)', 'Code'],
  ['editor.foldAll', 'Fold All (Collapse All)', 'Code'],
  ['editor.unfoldAll', 'Unfold All (Expand All)', 'Code'],
  ['git.commit', 'Commit', 'Git'],
  ['git.push', 'Push', 'Git'],
  ['git.pull', 'Pull', 'Git'],
  ['git.checkout', 'Checkout to… (Branches)', 'Git'],
  ['git.stash', 'Stash', 'Git'],
  ['git.viewHistory', 'View History', 'Git'],
  ['workbench.action.openSettings', 'Open Settings', 'Preferences'],
  ['workbench.action.openSettingsJson', 'Open User Settings (JSON)', 'Preferences'],
  ['workbench.action.openGlobalKeybindings', 'Open Keyboard Shortcuts (Keymap)', 'Preferences'],
  ['workbench.action.selectTheme', 'Color Theme', 'Preferences'],
  ['workbench.action.reloadWindow', 'Reload Window', 'Developer'],
  ['workbench.action.debug.start', 'Start Debugging', 'Run'],
  ['workbench.action.debug.run', 'Run Without Debugging', 'Run'],
  ['workbench.action.tasks.runTask', 'Run Task…', 'Run'],
];

export class ActionsProvider implements vscode.Disposable {
  private entries: Promise<ActionEntry[]> | undefined;
  private readonly sub = vscode.extensions.onDidChange(() => (this.entries = undefined));

  private load(): Promise<ActionEntry[]> {
    if (!this.entries) this.entries = this.build();
    return this.entries;
  }

  private async build(): Promise<ActionEntry[]> {
    const registered = new Set(await vscode.commands.getCommands(true));
    const out = new Map<string, ActionEntry>();
    const add = (id: string, title: string, category?: string) => {
      if (!registered.has(id) || out.has(id) || id.startsWith('searchEverywhere.')) return;
      out.set(id, { id, title, category });
    };

    for (const [id, title, category] of BUILT_INS) add(id, title, category);

    for (const ext of vscode.extensions.all) {
      const contributed = ext.packageJSON?.contributes?.commands;
      const list = Array.isArray(contributed) ? contributed : contributed ? [contributed] : [];
      for (const c of list) {
        const title = typeof c.title === 'string' ? c.title : c.title?.value;
        const category = typeof c.category === 'string' ? c.category : c.category?.value;
        // Skip un-localised NLS placeholders like "%command.title%".
        if (!c.command || !title || title.startsWith('%')) continue;
        add(c.command, title, category && !category.startsWith('%') ? category : undefined);
      }
    }
    return [...out.values()];
  }

  async search(ctx: SearchContext): Promise<SeItem[]> {
    if (!ctx.pattern) return [];
    const entries = await this.load();
    const scored: { e: ActionEntry; s: number }[] = [];
    for (const e of entries) {
      let s = score(ctx.pattern, e.title);
      if (s === undefined && e.category) {
        const c = score(ctx.pattern, `${e.category} ${e.title}`);
        if (c !== undefined) s = c - 1;
      }
      if (s !== undefined) scored.push({ e, s });
    }
    scored.sort((a, b) => b.s - a.s);
    const items: SeItem[] = scored.slice(0, ctx.limit).map(({ e }) => ({
      label: e.title,
      description: e.category,
      iconPath: new vscode.ThemeIcon('zap'),
      alwaysShow: true,
      run: () => vscode.commands.executeCommand(e.id),
    }));
    items.push(commandPaletteFallback(ctx.query));
    return items;
  }

  dispose() {
    this.sub.dispose();
  }
}

export function commandPaletteFallback(query: string): SeItem {
  return {
    label: `Search "${query}" in Command Palette`,
    description: 'includes all built-in commands',
    iconPath: new vscode.ThemeIcon('terminal-cmd'),
    alwaysShow: true,
    fallback: true,
    run: () => vscode.commands.executeCommand('workbench.action.quickOpen', `>${query}`),
  };
}
