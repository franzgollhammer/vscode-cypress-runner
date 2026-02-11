import * as vscode from 'vscode';
import { createTestController, setupWatchers } from './testController.js';
import { disposeRunner } from './testRunner.js';
import { SpecTreeProvider } from './specTreeProvider.js';

let controller: vscode.TestController;
const disposables: vscode.Disposable[] = [];

export function activate(context: vscode.ExtensionContext): void {
  controller = createTestController();
  disposables.push(controller);

  // Spec file tree in activity bar
  const specTreeProvider = new SpecTreeProvider();
  disposables.push(
    vscode.window.registerTreeDataProvider('cypressRunnerSpecs', specTreeProvider),
    vscode.commands.registerCommand('cypressRunner.refreshSpecs', () => specTreeProvider.refresh()),
  );

  const watchers = setupWatchers(specTreeProvider);
  disposables.push(...watchers);

  context.subscriptions.push(...disposables);
}

export function deactivate(): void {
  disposeRunner();
  disposables.forEach(d => d.dispose());
}
