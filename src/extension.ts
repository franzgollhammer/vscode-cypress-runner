import * as vscode from 'vscode';
import { createTestController, setupWatchers } from './testController.js';
import { disposeRunner } from './testRunner.js';

let controller: vscode.TestController;
const disposables: vscode.Disposable[] = [];

export function activate(context: vscode.ExtensionContext): void {
  controller = createTestController();
  disposables.push(controller);

  const watchers = setupWatchers();
  disposables.push(...watchers);

  context.subscriptions.push(...disposables);
}

export function deactivate(): void {
  disposeRunner();
  disposables.forEach(d => d.dispose());
}
