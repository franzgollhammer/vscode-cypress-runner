import * as vscode from 'vscode';

export interface ParsedTest {
  name: string;
  type: 'suite' | 'test';
  line: number;
  endLine: number;
  modifier?: 'only' | 'skip';
  children: ParsedTest[];
}

const TEST_PATTERN = /^(\s*)(describe|context|it|specify)(\.only|\.skip)?\s*\(\s*(['"`])(.*?)\4/;

export function parseTestFile(content: string): ParsedTest[] {
  const lines = content.split('\n');
  const root: ParsedTest[] = [];
  const stack: { test: ParsedTest; braceDepth: number }[] = [];
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Pop stack items whose brace scope has closed
    while (stack.length > 0 && braceDepth <= stack[stack.length - 1].braceDepth) {
      const popped = stack.pop()!;
      popped.test.endLine = i - 1;
    }

    const match = line.match(TEST_PATTERN);
    if (match) {
      const keyword = match[2];
      const modifier = match[3] ? (match[3].slice(1) as 'only' | 'skip') : undefined;
      const name = match[5];
      const type: 'suite' | 'test' = (keyword === 'it' || keyword === 'specify') ? 'test' : 'suite';

      const test: ParsedTest = {
        name,
        type,
        line: i,
        endLine: i,
        modifier,
        children: [],
      };

      // Count braces on this line BEFORE pushing to stack
      const openBraces = countChar(line, '{');
      const closeBraces = countChar(line, '}');
      braceDepth += openBraces - closeBraces;

      if (stack.length > 0) {
        stack[stack.length - 1].test.children.push(test);
      } else {
        root.push(test);
      }

      // Push to stack with the depth BEFORE this line's braces opened
      // so we pop when depth returns to that level
      if (type === 'suite') {
        stack.push({ test, braceDepth: braceDepth - openBraces });
      }
    } else {
      const openBraces = countChar(line, '{');
      const closeBraces = countChar(line, '}');
      braceDepth += openBraces - closeBraces;

      // Pop stack items after brace counting
      while (stack.length > 0 && braceDepth <= stack[stack.length - 1].braceDepth) {
        const popped = stack.pop()!;
        popped.test.endLine = i;
      }
    }
  }

  // Close any remaining open items
  for (const item of stack) {
    item.test.endLine = lines.length - 1;
  }

  return root;
}

function countChar(line: string, char: string): number {
  let count = 0;
  let inString = false;
  let stringChar = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inString) {
      if (c === stringChar && line[i - 1] !== '\\') {
        inString = false;
      }
    } else if (c === "'" || c === '"' || c === '`') {
      inString = true;
      stringChar = c;
    } else if (c === '/' && line[i + 1] === '/') {
      break; // line comment, stop counting
    } else if (c === char) {
      count++;
    }
  }
  return count;
}

export function getFullTestTitle(test: ParsedTest, ancestors: ParsedTest[]): string {
  return [...ancestors.map(a => a.name), test.name].join(' ');
}
