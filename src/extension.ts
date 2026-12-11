import * as vscode from 'vscode';
import { SearchEverywhere } from './searchEverywhere';
import { TabId } from './types';

export function activate(context: vscode.ExtensionContext) {
  const se = new SearchEverywhere(context);
  context.subscriptions.push(se);

  const open: [string, TabId][] = [
    ['searchEverywhere.open', 'all'],
    ['searchEverywhere.openClasses', 'classes'],
    ['searchEverywhere.openFiles', 'files'],
    ['searchEverywhere.openSymbols', 'symbols'],
    ['searchEverywhere.openActions', 'actions'],
    ['searchEverywhere.openText', 'text'],
  ];
  for (const [command, tab] of open) {
    context.subscriptions.push(vscode.commands.registerCommand(command, () => se.show(tab)));
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('searchEverywhere.nextTab', () => se.cycle(1)),
    vscode.commands.registerCommand('searchEverywhere.previousTab', () => se.cycle(-1)),
    vscode.commands.registerCommand('searchEverywhere.openInSplit', () => se.openActiveInSplit()),
    vscode.commands.registerCommand('searchEverywhere.toggleNonProject', () => se.toggleNonProject()),
    vscode.commands.registerCommand('searchEverywhere.rebuildIndex', () => {
      se.index.rebuild(true);
      vscode.window.setStatusBarMessage('Search Everywhere: rebuilding index…', 3000);
    }),
  );
  // Exposed for integration tests.
  return { searchEverywhere: se };
}

export function deactivate() {}
