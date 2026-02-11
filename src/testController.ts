import * as vscode from 'vscode';
import { parseTestFile, ParsedTest } from './testParser.js';
import { runTests, testItemData, TestItemMeta } from './testRunner.js';
import { getSpecPattern } from './config.js';

let controller: vscode.TestController;

export function createTestController(): vscode.TestController {
  controller = vscode.tests.createTestController('cypressRunner', 'Cypress');

  controller.resolveHandler = async (item) => {
    if (!item) {
      await discoverAllFiles();
    } else {
      await parseFileItem(item);
    }
  };

  const runProfile = controller.createRunProfile(
    'Run',
    vscode.TestRunProfileKind.Run,
    (request, token) => handleRunRequest(request, token),
  );

  void discoverAllFiles();

  return controller;
}

export function setupWatchers(onSpecsChanged?: { refresh(): void }): vscode.Disposable[] {
  const disposables: vscode.Disposable[] = [];

  // Watch for spec file changes on disk
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.cy.{js,ts,jsx,tsx}');
  watcher.onDidCreate(uri => { onFileChanged(uri); onSpecsChanged?.refresh(); });
  watcher.onDidChange(uri => onFileChanged(uri));
  watcher.onDidDelete(uri => { onFileDeleted(uri); onSpecsChanged?.refresh(); });
  disposables.push(watcher);

  // Watch for open document edits (live updates)
  disposables.push(
    vscode.workspace.onDidChangeTextDocument(e => {
      if (isSpecFile(e.document.uri)) {
        const fileItem = getOrCreateFileItem(e.document.uri);
        parseFileContents(fileItem, e.document.getText());
      }
    }),
  );

  // Parse already-open spec files
  disposables.push(
    vscode.workspace.onDidOpenTextDocument(doc => {
      if (isSpecFile(doc.uri)) {
        const fileItem = getOrCreateFileItem(doc.uri);
        parseFileContents(fileItem, doc.getText());
      }
    }),
  );

  // Ensure any documents open at activation are parsed
  for (const doc of vscode.workspace.textDocuments) {
    if (isSpecFile(doc.uri)) {
      const fileItem = getOrCreateFileItem(doc.uri);
      parseFileContents(fileItem, doc.getText());
    }
  }

  return disposables;
}

async function discoverAllFiles(): Promise<void> {
  const specPattern = await getSpecPattern();
  const files = await vscode.workspace.findFiles(specPattern, '**/node_modules/**');

  for (const uri of files) {
    const fileItem = getOrCreateFileItem(uri);
    await parseFileItem(fileItem);
  }
}

function getOrCreateFileItem(uri: vscode.Uri): vscode.TestItem {
  const id = uri.toString();
  const existing = controller.items.get(id);
  if (existing) {
    return existing;
  }

  const fileName = uri.path.split('/').pop()!;
  const item = controller.createTestItem(id, fileName, uri);
  item.canResolveChildren = true;
  controller.items.add(item);

  testItemData.set(id, { type: 'file' });

  return item;
}

async function parseFileItem(item: vscode.TestItem): Promise<void> {
  if (!item.uri) {
    return;
  }

  // Check if document is open, use that content
  const openDoc = vscode.workspace.textDocuments.find(
    doc => doc.uri.toString() === item.uri!.toString(),
  );

  let content: string;
  if (openDoc) {
    content = openDoc.getText();
  } else {
    const raw = await vscode.workspace.fs.readFile(item.uri);
    content = new TextDecoder().decode(raw);
  }

  parseFileContents(item, content);
}

function parseFileContents(fileItem: vscode.TestItem, content: string): void {
  const parsed = parseTestFile(content);

  // Clear existing children
  const toDelete: string[] = [];
  fileItem.children.forEach(child => toDelete.push(child.id));
  toDelete.forEach(id => fileItem.children.delete(id));

  // Build test items from parsed tree
  for (const test of parsed) {
    addParsedTest(fileItem, test, fileItem.uri!, []);
  }
}

function addParsedTest(
  parent: vscode.TestItem,
  parsed: ParsedTest,
  uri: vscode.Uri,
  ancestors: string[],
): void {
  const id = `${uri.toString()}::${[...ancestors, parsed.name].join('::')}`;
  const item = controller.createTestItem(id, parsed.name, uri);

  // Set range for gutter icon
  item.range = new vscode.Range(
    new vscode.Position(parsed.line, 0),
    new vscode.Position(parsed.endLine, 0),
  );

  const meta: TestItemMeta = {
    type: parsed.type === 'suite' ? 'suite' : 'test',
    fullTitle: [...ancestors, parsed.name].join(' '),
  };
  testItemData.set(id, meta);

  parent.children.add(item);

  // Recurse for children (suites)
  for (const child of parsed.children) {
    addParsedTest(item, child, uri, [...ancestors, parsed.name]);
  }
}

async function handleRunRequest(
  request: vscode.TestRunRequest,
  token: vscode.CancellationToken,
): Promise<void> {
  const run = controller.createTestRun(request);
  const items: vscode.TestItem[] = [];

  if (request.include) {
    request.include.forEach(item => items.push(item));
  } else {
    controller.items.forEach(item => items.push(item));
  }

  // Filter out excluded
  const filtered = items.filter(item => !request.exclude?.includes(item));

  await runTests(run, filtered, token);

  // End run after commands are sent to terminal
  // (terminal execution is async, user watches output)
  run.end();
}

function onFileChanged(uri: vscode.Uri): void {
  const fileItem = getOrCreateFileItem(uri);
  parseFileItem(fileItem);
}

function onFileDeleted(uri: vscode.Uri): void {
  const id = uri.toString();
  controller.items.delete(id);
  testItemData.delete(id);
}

function isSpecFile(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' && /\.cy\.(js|ts|jsx|tsx)$/.test(uri.path);
}
