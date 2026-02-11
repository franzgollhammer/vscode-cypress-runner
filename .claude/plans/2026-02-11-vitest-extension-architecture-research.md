# Vitest VS Code Extension Architecture Research

## Key Finding: NOT CodeLens

The Vitest extension does **NOT** use CodeLens for play icons. It uses the **VS Code Testing API** (`vscode.tests`), which is a dedicated API that automatically renders gutter play icons when `TestItem` objects have a `range` property set.

---

## Architecture Overview

### 1. Play Icons (Gutter Decorations)

**API**: `vscode.tests.createTestController()` + `TestItem.range`

VS Code's Testing API automatically renders green play/run icons in the editor gutter for any `TestItem` that has:
- A `uri` (file location)
- A `range` (line/column position in the file)

The extension does NOT manually create decorations or CodeLens providers. The Testing API handles this automatically.

**Key code** (`testTree.ts`):
```ts
const position = new vscode.Position(location.line - 1, location.column)
testItem.range = new vscode.Range(position, position)
```

When a test item has a range, VS Code renders a play icon at that line in the gutter.

### 2. Test Detection / Parsing

Two approaches depending on Vitest version:

#### Modern (Vitest 4+) - `packages/worker/src/runner.ts`
- Uses `vitest.experimental_parseSpecifications()` to collect tests
- Vitest itself handles test discovery natively
- The reporter (`packages/worker/src/reporter.ts`) receives `TestModule` events via `onTestModuleCollected`

#### Legacy (Vitest 3) - `packages/worker-legacy/src/collect.ts`
- Uses **acorn** (JS parser) + **acorn-walk** to AST-parse test files
- Parses the **Vite-transformed SSR output** (not raw source)
- Uses source maps to map back to original positions
- Walks `CallExpression` nodes looking for:
  - `describe`, `suite` -> type: 'suite'
  - `it`, `test`, or names starting with `test` / ending with `Test` -> type: 'test'
- Handles `.only`, `.skip`, `.todo`, `.each`, `.for` modifiers
- Extracts test names from the first argument (string literal or template literal)

**Key function** (`collect.ts`):
```ts
function isVitestFunctionName(name: string) {
  return name === 'describe' || name === 'suite' || isTestFunctionName(name)
}

// AST walk:
walkAst(ast, {
  CallExpression(node) {
    const name = getName(callee)
    if (!isVitestFunctionName(name)) return
    // extract position, name, mode (skip/only/todo)
    definitions.push({ start, end, name: message, type, mode })
  }
})
```

### 3. Test Tree Construction

**File**: `packages/extension/src/testTree.ts`

- `TestController` creates `TestItem` objects organized hierarchically:
  - Workspace folders -> Folders -> Files -> Suites -> Test cases
- Each `TestItem` is registered with metadata via a `WeakMap` (`testTreeData.ts`)
- Types: `TestFolder`, `TestFile`, `TestSuite`, `TestCase`
- The `resolveHandler` on the controller triggers test collection when a file is opened

### 4. Running Tests from Play Icon Click

**Flow**:
1. User clicks play icon -> VS Code calls `TestRunProfile.runHandler`
2. `runHandler` delegates to `TestRunner.runTests()` (`runner.ts`)
3. Runner creates a `TestRunRequest` with included test items
4. For specific tests, it builds a **test name pattern** (regex) from the test hierarchy
5. Calls `api.runFiles(files, testNamePattern)` via birpc RPC
6. RPC call reaches the worker process running Vitest
7. Worker calls `vitest.rerunTestSpecifications(specifications)`
8. Results flow back via RPC events: `onCollected`, `onTaskUpdate`, `onTestRunEnd`
9. `TestRun` object marks tests as passed/failed/skipped

**Test name pattern** (`testTreeData.ts`):
```ts
getTestNamePattern() {
  // builds regex like: ^\s?describe name test name$
  const patterns = [escapeTestName(this.data.label, this.dynamic)]
  let iter = this.data.parent
  while (iter) {
    if (iter instanceof TestFile || iter instanceof TestFolder) break
    patterns.push(escapeTestName(iter.label, iter.name.dynamic))
    iter = iter.parent
  }
  return `\\s?${patterns.reverse().join(' ')}`
}
```

### 5. Communication Architecture

- Extension <-> Worker communication via **birpc** (bi-directional RPC)
- Transport: either `child_process` (default) or VS Code terminal + WebSocket
- Serialization: `v8.serialize` / `v8.deserialize`
- Worker runs Vitest in watch mode, extension sends commands

### 6. Run Profiles

Three profiles per Vitest project:
- **Run** (`TestRunProfileKind.Run`) - normal test execution
- **Debug** (`TestRunProfileKind.Debug`) - attaches debugger
- **Coverage** (`TestRunProfileKind.Coverage`) - runs with coverage enabled

Each profile has a `tag` scoping it to its Vitest project's tests.

---

## Key VS Code APIs Used

| API | Purpose |
|-----|---------|
| `vscode.tests.createTestController()` | Entry point, creates the test controller |
| `controller.createTestItem()` | Creates test nodes (file, suite, test) |
| `controller.createRunProfile()` | Defines run/debug/coverage profiles |
| `controller.createTestRun()` | Creates a test run instance |
| `TestItem.range` | **Triggers gutter play icon rendering** |
| `TestItem.canResolveChildren` | Lazy test discovery on file open |
| `TestRun.passed/failed/skipped/enqueued` | Report test results |
| `TestRunRequest.include` | Which tests to run |
| `vscode.TestTag` | Scope tests to specific profiles |

## Key Dependencies

- **birpc**: Bi-directional RPC for extension<->worker communication
- **acorn** + **acorn-walk**: AST parsing for legacy test collection
- **pathe**: Path normalization
- **istanbul-to-vscode**: Coverage report conversion

---

## Unresolved Questions

- Does Cypress have equivalent AST-parseable test function names?
- Can we reuse acorn-based parsing or need tree-sitter for Cypress?
- Should we spawn a long-running Cypress process or run per-test?
- How to handle Cypress's unique async command chain in test name extraction?
