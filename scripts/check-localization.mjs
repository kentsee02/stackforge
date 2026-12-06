import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const han = /\p{Script=Han}/u;

export async function checkLocalization(files, catalog) {
  const allowed = new Set(typeof catalog === 'string' ? [catalog] : catalog);
  for (const file of files) {
    if (allowed.has(file)) continue;
    const text = await readFile(file, 'utf8');
    if (!han.test(text)) continue;
    if (file.endsWith('.html')) throw new Error('Use English source text and catalog translations in ' + file);
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    function visit(node) {
      // Regexes can recognize localized messages from external tools and old task records.
      if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && han.test(node.text)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        throw new Error('Use an English source key in ' + file + ':' + line);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
