import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export interface CypressRunnerConfig {
  cypressCommand: string;
  browser: string;
  grepInstalled: boolean;
  specPattern: string;
  projectRoot: string;
}

const DEFAULT_SPEC_PATTERN = 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}';
const CONFIG_GLOB = '**/cypress.config.{ts,js,mjs,cjs}';
const CONFIG_FILE_RE = /cypress\.config\.(ts|js|mjs|cjs)$/;

export function getConfig(): CypressRunnerConfig {
  const config = vscode.workspace.getConfiguration('cypressRunner');
  return {
    cypressCommand: config.get<string>('cypressCommand', 'npx cypress run'),
    browser: config.get<string>('browser', ''),
    grepInstalled: config.get<boolean>('grepInstalled', true),
    specPattern: DEFAULT_SPEC_PATTERN,
    projectRoot: config.get<string>('projectRoot', ''),
  };
}

export async function getSpecPattern(): Promise<string> {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    return DEFAULT_SPEC_PATTERN;
  }

  const workspaceRoot = workspaceFolder.uri.fsPath;

  const configPath = await resolveCypressConfigFile();
  if (configPath) {
    try {
      const content = fs.readFileSync(configPath, 'utf-8');
      const match = content.match(/specPattern\s*:\s*['"`](.+?)['"`]/);
      if (match) {
        return resolveSpecPattern(match[1], configPath, workspaceRoot);
      }
    } catch {
      // ignore and fall back to default
    }
  }

  return DEFAULT_SPEC_PATTERN;
}

export async function resolveCypressConfigFile(): Promise<string | undefined> {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    return undefined;
  }

  const workspaceRoot = workspaceFolder.uri.fsPath;
  const projectRoot = getProjectRootPath(workspaceFolder);
  const safeProjectRoot = ensureWithinWorkspace(projectRoot, workspaceRoot);
  const relRoot = path.relative(workspaceRoot, safeProjectRoot);
  const prefix = relRoot ? `${toPosixPath(relRoot)}/` : '';

  const candidates = await vscode.workspace.findFiles(
    `${prefix}${CONFIG_GLOB}`,
    '**/node_modules/**',
  );

  if (candidates.length === 0) {
    return undefined;
  }

  const rootMatch = candidates.find(uri => isPreferredConfig(uri.fsPath, safeProjectRoot, ''));
  if (rootMatch) {
    return rootMatch.fsPath;
  }

  const cypressMatch = candidates.find(uri => isPreferredConfig(uri.fsPath, safeProjectRoot, 'cypress'));
  if (cypressMatch) {
    return cypressMatch.fsPath;
  }

  const sorted = [...candidates].sort((a, b) => {
    const aRel = path.relative(safeProjectRoot, a.fsPath);
    const bRel = path.relative(safeProjectRoot, b.fsPath);
    return aRel.length - bRel.length;
  });

  return sorted[0].fsPath;
}

function getProjectRootPath(workspaceFolder: vscode.WorkspaceFolder): string {
  const config = vscode.workspace.getConfiguration('cypressRunner');
  const projectRoot = config.get<string>('projectRoot', '').trim();

  if (!projectRoot) {
    return workspaceFolder.uri.fsPath;
  }

  return path.resolve(workspaceFolder.uri.fsPath, projectRoot);
}

function resolveSpecPattern(
  specPattern: string,
  configPath: string,
  workspaceRoot: string,
): string {
  const configDir = path.dirname(configPath);
  const relRoot = toPosixPath(path.relative(workspaceRoot, configDir));

  if (path.isAbsolute(specPattern)) {
    const relPattern = path.relative(workspaceRoot, specPattern);
    if (relPattern.startsWith('..')) {
      return DEFAULT_SPEC_PATTERN;
    }
    return toPosixPath(relPattern);
  }

  if (!relRoot || relRoot === '.') {
    return specPattern;
  }

  return `${relRoot}/${specPattern}`;
}

function ensureWithinWorkspace(projectRoot: string, workspaceRoot: string): string {
  const rel = path.relative(workspaceRoot, projectRoot);
  if (rel.startsWith('..')) {
    return workspaceRoot;
  }

  return projectRoot;
}

function isPreferredConfig(filePath: string, projectRoot: string, subdir: string): boolean {
  const rel = toPosixPath(path.relative(projectRoot, filePath));
  if (!rel || rel.startsWith('..')) {
    return false;
  }

  if (!subdir) {
    return CONFIG_FILE_RE.test(rel);
  }

  return new RegExp(`^${subdir}/cypress\\.config\\.(ts|js|mjs|cjs)$`).test(rel);
}

export function isGrepPluginAvailable(): boolean {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    return false;
  }

  const config = vscode.workspace.getConfiguration('cypressRunner');
  const explicit = config.inspect<boolean>('grepInstalled');
  // If user explicitly set the value, respect it
  if (explicit?.workspaceValue !== undefined || explicit?.globalValue !== undefined) {
    return config.get<boolean>('grepInstalled', false);
  }

  // Auto-detect: check node_modules for @cypress/grep
  const projectRoot = getProjectRootPath(workspaceFolder);
  const grepPkg = path.join(projectRoot, 'node_modules', '@cypress', 'grep', 'package.json');
  return fs.existsSync(grepPkg);
}

function toPosixPath(input: string): string {
  return input.split(path.sep).join('/');
}
