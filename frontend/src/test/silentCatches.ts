import { parse as parseSvelte } from 'svelte/compiler';
import ts from 'typescript';

/**
 * Counts the promise rejection handlers of a source file that take the rejection and return
 * nothing: `.catch(() => {})`, `.catch(() => undefined)`, `.catch(() => null)`, `=> void 0`, with
 * no parameter, a named or an underscore one, `async` or not, however the formatter wrapped the
 * call.
 *
 * THE COUNT IS READ FROM A SYNTAX TREE, NOT FROM TEXT. An earlier lexer blanked strings and comments
 * and then ran a regex; a quote inside a regex literal (`/codecs=([^;"]+)/`) or an apostrophe in
 * markup text was read as the start of a string and silently blanked real code after it, so a new
 * silent catch there was invisible to the ratchet. A parser cannot be desynchronised that way:
 * comments, strings, template literals and regex literals are not code nodes, so a quoted shape is
 * never counted, and a handler is found wherever it is in the tree. `.ts` goes through TypeScript's
 * own parser; `.svelte` through `svelte/compiler`, whose tree covers the script blocks AND the
 * handlers written in markup. A body holding only a comment (`() => { /* why *\/ }`) is still an
 * empty block and still counted.
 */

type Node = Record<string, unknown> & { type?: string };

/** Whether an arrow function from the TypeScript tree is an empty rejection handler. */
function isEmptyTsHandler(fn: ts.Expression): boolean {
  if (!ts.isArrowFunction(fn)) return false;
  if (fn.parameters.length > 1 || fn.parameters.some((p) => !ts.isIdentifier(p.name))) return false;
  const body = fn.body;
  if (ts.isBlock(body)) return body.statements.length === 0;
  if (ts.isIdentifier(body)) return body.text === 'undefined';
  if (body.kind === ts.SyntaxKind.NullKeyword) return true;
  return ts.isVoidExpression(body) && ts.isNumericLiteral(body.expression);
}

/** The empty rejection handlers of TypeScript source text. */
function countInTypeScript(text: string, fileName: string): number {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  // createSourceFile never throws: a file it cannot parse gives a partial tree and a silent under-count.
  const diagnostics =
    (source as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (diagnostics.length > 0) {
    const first = ts.flattenDiagnosticMessageText(diagnostics[0].messageText, ' ');
    throw new Error(`silentCatches: ${fileName} does not parse: ${first}`);
  }
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'catch' &&
      node.arguments.length === 1 &&
      isEmptyTsHandler(node.arguments[0])
    ) {
      n++;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return n;
}

/** Whether an ESTree arrow function (Svelte's tree) is an empty rejection handler. */
function isEmptyEstreeHandler(fn: Node): boolean {
  if (fn.type !== 'ArrowFunctionExpression') return false;
  const params = fn.params as Node[];
  if (params.length > 1 || params.some((p) => p.type !== 'Identifier')) return false;
  const body = fn.body as Node;
  if (body.type === 'BlockStatement') return (body.body as unknown[]).length === 0;
  if (body.type === 'Identifier') return body.name === 'undefined';
  if (body.type === 'Literal') return body.raw === 'null';
  return (
    body.type === 'UnaryExpression' &&
    body.operator === 'void' &&
    (body.argument as Node).type === 'Literal'
  );
}

/** The empty rejection handlers of a Svelte component: its scripts and its markup. */
function countInSvelte(text: string): number {
  const root = parseSvelte(text, { modern: true }) as unknown as Node;
  let n = 0;
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as Node;
    const callee = node.callee as Node | undefined;
    const args = node.arguments as Node[] | undefined;
    if (
      node.type === 'CallExpression' &&
      callee?.type === 'MemberExpression' &&
      !callee.computed &&
      (callee.property as Node).name === 'catch' &&
      args?.length === 1 &&
      isEmptyEstreeHandler(args[0])
    ) {
      n++;
    }
    for (const key of Object.keys(node)) visit(node[key]);
  };
  visit(root);
  return n;
}

/**
 * How many empty rejection handlers `text` holds. `fileName` picks the parser by extension
 * (`.svelte` or TypeScript, the default).
 */
export function countSilentCatches(text: string, fileName = 'file.ts'): number {
  return fileName.endsWith('.svelte') ? countInSvelte(text) : countInTypeScript(text, fileName);
}

/** The `try { } catch { }` shape: a handler whose block holds no statement (a comment is not one). */
export function countEmptyCatchBlocks(text: string, fileName = 'file.ts'): number {
  if (fileName.endsWith('.svelte')) {
    const root = parseSvelte(text, { modern: true }) as unknown as Node;
    let n = 0;
    const seen = new Set<object>();
    const visit = (value: unknown): void => {
      if (!value || typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      const node = value as Node;
      if (node.type === 'CatchClause' && ((node.body as Node).body as unknown[]).length === 0) n++;
      for (const key of Object.keys(node)) visit(node[key]);
    };
    visit(root);
    return n;
  }
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCatchClause(node) && node.block.statements.length === 0) n++;
    ts.forEachChild(node, visit);
  };
  visit(source);
  return n;
}

/** The storage globals whose access throws on a denied or full origin. */
const STORAGE_GLOBAL = /\b(local|session)Storage\b/;

/**
 * How many `try { ...localStorage / sessionStorage... } catch { }` blocks of `text` answer with no
 * call and no `throw` in the handler: the storage fault is swallowed unspoken (`return null`, a
 * bare comment). A handler that calls anything (`Log.w`, `console.warn`, `guardedStorage`) or
 * rethrows is not counted; so a storage call goes through `guardedStorage` / `guardedStorageRead`
 * (`utils/browserStorage.ts`), which classify the throw and say it once.
 *
 * THIS RATCHET IS A FLOOR, NOT A PROOF: any call in the handler counts as speaking (a call that
 * does nothing passes), and only the literal globals `localStorage` / `sessionStorage` are seen
 * (a storage passed in as a parameter, or reached through `window.`-less aliases, is not).
 */
export function countSilentStorageCatches(text: string, fileName = 'file.ts'): number {
  if (fileName.endsWith('.svelte')) {
    const root = parseSvelte(text, { modern: true }) as unknown as Node;
    let n = 0;
    const seen = new Set<object>();
    const speaks = (value: unknown): boolean => {
      if (!value || typeof value !== 'object') return false;
      if (Array.isArray(value)) return value.some(speaks);
      const node = value as Node;
      if (node.type === 'CallExpression' || node.type === 'ThrowStatement') return true;
      return Object.keys(node).some((key) => speaks(node[key]));
    };
    const visit = (value: unknown): void => {
      if (!value || typeof value !== 'object' || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      const node = value as Node & { start?: number; end?: number };
      const block = node.block as (Node & { start: number; end: number }) | undefined;
      if (node.type === 'TryStatement' && node.handler && block) {
        const tried = text.slice(block.start, block.end);
        if (STORAGE_GLOBAL.test(tried) && !speaks((node.handler as Node).body)) n++;
      }
      for (const key of Object.keys(node)) visit(node[key]);
    };
    visit(root);
    return n;
  }
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const speaks = (node: ts.Node): boolean =>
    ts.isCallExpression(node) ||
    ts.isThrowStatement(node) ||
    ts.forEachChild(node, speaks) === true;
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isTryStatement(node) &&
      node.catchClause &&
      STORAGE_GLOBAL.test(node.tryBlock.getText(source)) &&
      !speaks(node.catchClause.block)
    ) {
      n++;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return n;
}
