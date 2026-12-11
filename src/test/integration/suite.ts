// Integration checks against a real workspace (run via runIntegration.ts).
import * as vscode from 'vscode';
import type { SearchEverywhere } from '../../searchEverywhere';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function run(): Promise<void> {
  const ext = vscode.extensions.getExtension('olorunda.search-everywhere')!;
  const { searchEverywhere: se } = (await ext.activate()) as { searchEverywhere: SearchEverywhere };
  const index = se.index;

  const t0 = Date.now();
  await sleep(500);
  while (index.isIndexing && Date.now() - t0 < 120_000) await sleep(200);
  console.log(`[it] indexed ${index.fileCount} files in ${Date.now() - t0}ms`);

  const queries: [string, boolean][] = (process.env.SE_QUERIES ?? 'FAS:c,checkLily:s,Admin::allowed:s,NonPortVerify:c,User.getReal:s,partnerPayment:s')
    .split(',')
    .map((q) => {
      const i = q.lastIndexOf(':');
      return [q.slice(0, i), q.slice(i + 1) === 'c'];
    });
  for (const [q, classes] of queries) {
    const s = Date.now();
    const hits = index.search(q, { classes, includeNonProject: false, limit: 5 });
    const ms = Date.now() - s;
    console.log(`[it] ${classes ? 'class ' : 'symbol'} "${q}" (${ms}ms):`);
    for (const h of hits) {
      console.log(`[it]    ${h.entry.name}  in ${h.entry.container ?? '-'}  ${vscode.workspace.asRelativePath(vscode.Uri.parse(h.entry.key))}:${h.entry.line + 1}`);
    }
    if (!hits.length) console.log('[it]    (no results)');
  }

  if (process.env.SE_NONPROJECT) {
    const t1 = Date.now();
    index.ensureNonProject();
    await sleep(500);
    while (index.isIndexing && Date.now() - t1 < 300_000) await sleep(200);
    console.log(`[it] with non-project: ${index.fileCount} files, +${Date.now() - t1}ms`);
    for (const q of ['Model', 'Eloquent\\Model', 'Collection']) {
      const hits = index.search(q, { classes: true, includeNonProject: true, limit: 3 });
      console.log(`[it] class "${q}" incl. non-project:`);
      for (const h of hits) console.log(`[it]    ${h.entry.name}  in ${h.entry.container ?? '-'}  ${vscode.workspace.asRelativePath(vscode.Uri.parse(h.entry.key))}`);
    }
  }
}
