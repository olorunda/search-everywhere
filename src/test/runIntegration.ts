// Runs the integration suite inside a real editor: `npm run test:integration -- <workspace> [editor binary]`.
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main() {
  const workspace = process.argv[2];
  const executable = process.argv[3] ?? process.env.VSCODE_EXECUTABLE;
  if (!workspace) throw new Error('usage: runIntegration <workspace> [editor executable]');
  await runTests({
    vscodeExecutablePath: executable,
    extensionDevelopmentPath: path.resolve(__dirname, '../..'),
    extensionTestsPath: path.resolve(__dirname, 'integration/suite'),
    launchArgs: [
      workspace,
      // Isolated profile so the test never talks to an editor you have open.
      `--user-data-dir=${path.join(os.tmpdir(), 'se-it-user')}`,
      `--extensions-dir=${path.join(os.tmpdir(), 'se-it-ext')}`,
      '--disable-extensions', '--enable-proposed-api=olorunda.search-everywhere', '--skip-welcome',
      '--new-window',
    ],
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
