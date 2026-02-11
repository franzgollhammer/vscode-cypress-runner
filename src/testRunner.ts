import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { getConfig, resolveCypressConfigFile, isGrepPluginAvailable } from './config.js';

const TERMINAL_NAME = 'Cypress Runner';

let activeTerminal: vscode.Terminal | undefined;

export async function runTests(
  run: vscode.TestRun,
  items: vscode.TestItem[],
  token: vscode.CancellationToken,
): Promise<void> {
  const config = getConfig();
  const configFile = await resolveCypressConfigFile();

  for (const item of items) {
    if (token.isCancellationRequested) {
      run.skipped(item);
      continue;
    }

    const command = buildCommand(item, config, configFile);
    if (!command) {
      run.skipped(item);
      continue;
    }

    run.started(item);
    executeInTerminal(command);

    // Mark enqueued - we can't track terminal exit easily,
    // so we mark started. User sees output in terminal.
    // We'll mark passed optimistically - terminal output is visible.
    markSubtreeStarted(run, item);
  }
}

function buildCommand(
  item: vscode.TestItem,
  config: { cypressCommand: string; browser: string; projectRoot: string },
  configFile: string | undefined,
): string | undefined {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    return undefined;
  }

  const projectRoot = resolveProjectRoot(config, workspaceFolder, configFile);

  // Walk up to find the file-level TestItem and collect ancestor names
  const ancestors: string[] = [];
  let fileItem: vscode.TestItem | undefined;
  let current: vscode.TestItem | undefined = item;

  // Determine if this item is a file (no parent with uri) or a test/suite
  const itemData = testItemData.get(item.id);
  const isFile = itemData?.type === 'file';

  let cmd = config.cypressCommand;
  if (configFile && !cmd.includes('--config-file')) {
    cmd += ` --config-file "${configFile}"`;
  }
  if (projectRoot !== workspaceFolder.uri.fsPath && !cmd.includes('--project')) {
    cmd += ` --project "${projectRoot}"`;
  }

  if (isFile) {
    const specPath = item.uri!.fsPath;
    cmd += ` --spec "${specPath}"`;
  } else {
    // Find file ancestor and build grep title
    const titleParts: string[] = [];
    let walker: vscode.TestItem | undefined = item;

    while (walker) {
      const data = testItemData.get(walker.id);
      if (data?.type === 'file') {
        fileItem = walker;
        break;
      }
      titleParts.unshift(walker.label);
      walker = walker.parent;
    }

    if (!fileItem?.uri) {
      return undefined;
    }

    const specPath = fileItem.uri.fsPath;
    cmd += ` --spec "${specPath}"`;

    if (titleParts.length > 0) {
      if (isGrepPluginAvailable()) {
        const grepTitle = titleParts.join(' ');
        const escaped = escapeGrep(grepTitle);
        cmd += ` --env grep="${escaped}"`;
      } else if (item.range) {
        // Fallback: inject .only temporarily, run, then revert
        const line = item.range.start.line;
        const type = itemData?.type === 'suite' ? 'suite' : 'test';

        if (config.browser) {
          cmd += ` --browser ${config.browser}`;
        }

        return wrapWithOnlyInjection(cmd, specPath, line, type);
      }
    }
  }

  if (config.browser) {
    cmd += ` --browser ${config.browser}`;
  }

  return cmd;
}

function resolveProjectRoot(
  config: { projectRoot: string },
  workspaceFolder: vscode.WorkspaceFolder,
  configFile: string | undefined,
): string {
  if (config.projectRoot) {
    return path.resolve(workspaceFolder.uri.fsPath, config.projectRoot);
  }

  if (configFile) {
    return path.dirname(configFile);
  }

  return workspaceFolder.uri.fsPath;
}

function wrapWithOnlyInjection(
  cypressCmd: string,
  specPath: string,
  line: number,
  type: 'test' | 'suite',
): string {
  const helperPath = ensureHelperScript();
  const p = JSON.stringify(specPath);
  const h = JSON.stringify(helperPath);
  return `node ${h} inject ${p} ${line} ${type} && ${cypressCmd}; node ${h} revert ${p}`;
}

let helperScriptPath: string | undefined;

function ensureHelperScript(): string {
  if (helperScriptPath && fs.existsSync(helperScriptPath)) {
    return helperScriptPath;
  }

  const script = `
const fs = require('fs');
const [,, action, specPath, lineStr, type] = process.argv;
const bakPath = specPath + '.cypress-runner-bak';

if (action === 'inject') {
  const line = parseInt(lineStr, 10);
  fs.copyFileSync(specPath, bakPath);
  const lines = fs.readFileSync(specPath, 'utf8').split('\\n');
  const re = type === 'suite'
    ? /\\b(describe|context)(\\s*\\()/
    : /\\b(it|specify)(\\s*\\()/;
  lines[line] = lines[line].replace(re, '$1.only$2');
  fs.writeFileSync(specPath, lines.join('\\n'));
} else if (action === 'revert') {
  if (fs.existsSync(bakPath)) {
    fs.copyFileSync(bakPath, specPath);
    fs.unlinkSync(bakPath);
  }
}
`.trimStart();

  helperScriptPath = path.join(os.tmpdir(), 'cypress-runner-only-helper.js');
  fs.writeFileSync(helperScriptPath, script);
  return helperScriptPath;
}

function escapeGrep(title: string): string {
  // Escape chars that are special in regex and shell
  return title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function executeInTerminal(command: string): void {
  // Reuse existing terminal or create new one
  if (activeTerminal) {
    try {
      // Check if terminal is still alive by accessing its name
      activeTerminal.name;
    } catch {
      activeTerminal = undefined;
    }
  }

  // Check if terminal was disposed
  const existing = vscode.window.terminals.find(t => t.name === TERMINAL_NAME);
  if (existing) {
    activeTerminal = existing;
  } else {
    activeTerminal = vscode.window.createTerminal({ name: TERMINAL_NAME });
  }

  activeTerminal.show();
  activeTerminal.sendText(command);
}

function markSubtreeStarted(run: vscode.TestRun, item: vscode.TestItem): void {
  item.children.forEach(child => {
    run.started(child);
    markSubtreeStarted(run, child);
  });
}

// Registry to store metadata about test items (type: file/suite/test)
export interface TestItemMeta {
  type: 'file' | 'suite' | 'test';
  fullTitle?: string;
}

export const testItemData = new Map<string, TestItemMeta>();

export function disposeRunner(): void {
  activeTerminal?.dispose();
  activeTerminal = undefined;
  testItemData.clear();
}
