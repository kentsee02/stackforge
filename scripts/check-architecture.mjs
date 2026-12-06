import { readFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

function sourceImports(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const imports = [];
  function visit(node) {
    let specifier;
    let typeOnly = false;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      specifier = node.arguments[0];
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal;
      typeOnly = true;
    }
    if (specifier && ts.isStringLiteralLike(specifier) && /^\.\.?\//.test(specifier.text)) {
      imports.push({ target: resolve(dirname(file), specifier.text), typeOnly });
    }
    for (const doc of node.jsDoc ?? []) visit(doc);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return imports;
}

export async function checkArchitecture(sourceRoot, files) {
  const dependencies = new Map();
  const describe = file => relative(sourceRoot, file).split(sep).join('/');
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const from = describe(file);
    const targets = sourceImports(file, source);
    for (const { target } of targets) {
      const to = describe(target);
      if (to.startsWith('../public/') || to === '../public') {
        throw new Error('Server modules must not import frontend assets: ' + from + ' -> ' + to);
      }
      if (!from.startsWith('http/') && to.startsWith('http/')) {
        throw new Error('Only HTTP modules can import HTTP adapters: ' + from + ' -> ' + to);
      }
      if (from.startsWith('platform/') && !/^(platform|contracts)\//.test(to)) {
        throw new Error('Platform helpers must be independent of application modules: ' + from + ' -> ' + to);
      }
      if (/^(projects|generation)\//.test(from) && to.startsWith('database/')) {
        throw new Error(
          'Project and generation modules must receive database capabilities through the composition root: ' +
            from +
            ' -> ' +
            to
        );
      }
      if (from.startsWith('database/') && to.startsWith('projects/')) {
        throw new Error('Database modules must use shared workspace contracts: ' + from + ' -> ' + to);
      }
      if (from.startsWith('workspace/') && !/^(workspace|platform|contracts)\//.test(to)) {
        throw new Error('Workspace scanning must be independent of application modules: ' + from + ' -> ' + to);
      }
      if (from.startsWith('contracts/') && !to.startsWith('contracts/')) {
        throw new Error('Shared contracts must be independent of application modules: ' + from + ' -> ' + to);
      }
    }
    dependencies.set(
      file,
      targets.filter(item => !item.typeOnly).map(item => item.target)
    );
  }

  const stack = new Set();
  const visited = new Set();
  function visit(file) {
    if (visited.has(file) || !dependencies.has(file)) return;
    if (stack.has(file)) {
      const path = [...stack];
      const cycle = [...path.slice(path.indexOf(file)), file].map(describe).join(' -> ');
      throw new Error('Circular source dependency: ' + cycle);
    }
    stack.add(file);
    for (const target of dependencies.get(file)) visit(target);
    stack.delete(file);
    visited.add(file);
  }
  for (const file of files) visit(file);
}
