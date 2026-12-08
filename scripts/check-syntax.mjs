import { readFile } from 'node:fs/promises';
import ts from 'typescript';

/**
 * Parse every source file as standard ECMAScript/ESM via TypeScript's JS lexer/parser,
 * failing fast with file, line, and column on any syntax error without spawning Node subprocesses.
 * @param {string[]} files
 */
export async function checkSyntax(files) {
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const diagnostics = /** @type {ts.SourceFile & { parseDiagnostics?: ts.DiagnosticWithLocation[] }} */ (source)
      .parseDiagnostics;
    const first = diagnostics?.[0];
    if (!first) continue;
    const { line, character } = source.getLineAndCharacterOfPosition(first.start ?? 0);
    const message = ts.flattenDiagnosticMessageText(first.messageText, ' ');
    throw new SyntaxError(`${file}:${line + 1}:${character + 1}: ${message}`);
  }
}
