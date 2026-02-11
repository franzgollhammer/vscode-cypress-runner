import * as vscode from 'vscode';
import * as path from 'path';
import { getSpecPattern } from './config.js';

type TreeNode = FolderNode | FileNode;

interface FolderNode {
  type: 'folder';
  name: string;
  children: Map<string, TreeNode>;
}

interface FileNode {
  type: 'file';
  name: string;
  uri: vscode.Uri;
}

export class SpecTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private root: FolderNode = { type: 'folder', name: '', children: new Map() };

  constructor() {
    void this.buildTree();
  }

  refresh(): void {
    void this.buildTree();
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.type === 'folder') {
      const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded);
      item.iconPath = vscode.ThemeIcon.Folder;
      item.contextValue = 'folder';
      return item;
    }

    const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.None);
    item.iconPath = vscode.ThemeIcon.File;
    item.resourceUri = node.uri;
    item.contextValue = 'specFile';
    item.command = {
      command: 'vscode.open',
      title: 'Open Spec File',
      arguments: [node.uri],
    };
    return item;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (!element) {
      return [...this.root.children.values()];
    }
    if (element.type === 'folder') {
      return [...element.children.values()];
    }
    return [];
  }

  private async buildTree(): Promise<void> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      this.root = { type: 'folder', name: '', children: new Map() };
      this._onDidChangeTreeData.fire(undefined);
      return;
    }

    const specPattern = await getSpecPattern();
    const files = await vscode.workspace.findFiles(specPattern, '**/node_modules/**');
    const root: FolderNode = { type: 'folder', name: '', children: new Map() };
    const wsRoot = workspaceFolder.uri.fsPath;

    for (const uri of files) {
      const relPath = path.relative(wsRoot, uri.fsPath);
      const parts = relPath.split(path.sep);
      const fileName = parts.pop()!;

      let current = root;
      for (const part of parts) {
        let child = current.children.get(part);
        if (!child || child.type !== 'folder') {
          child = { type: 'folder', name: part, children: new Map() };
          current.children.set(part, child);
        }
        current = child;
      }

      current.children.set(fileName, { type: 'file', name: fileName, uri });
    }

    this.root = root;
    this._onDidChangeTreeData.fire(undefined);
  }
}
