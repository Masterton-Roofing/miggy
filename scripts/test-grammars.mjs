import { readFile } from "node:fs/promises";
import { Language, Parser } from "web-tree-sitter";

const root = new URL("../grammars/", import.meta.url);
const runtimeUrl = new URL("../node_modules/web-tree-sitter/web-tree-sitter.wasm", import.meta.url);
const runtime = await WebAssembly.compile(await readFile(runtimeUrl));

await Parser.init({
  instantiateWasm(imports, receiveInstance) {
    const instance = new WebAssembly.Instance(runtime, imports);
    receiveInstance(instance, runtime);
    return instance.exports;
  },
});

const cases = [
  ["c", "tree-sitter-c.wasm", "int main(void) { return 0; }", "int main( {"],
  ["cpp", "tree-sitter-cpp.wasm", "int main() { return 0; }", "int main( {"],
  ["java", "tree-sitter-java.wasm", "class Main { public static void main(String[] args) {} }", "class Main { void main( { }"],
  ["python", "tree-sitter-python.wasm", "def greet():\n    return 'hi'\n", "def greet(:"],
  ["typescript", "tree-sitter-typescript.wasm", "const answer: number = 42;", "const answer: number = ;"],
  ["typescript", "tree-sitter-tsx.wasm", "const view = <div className=\"ok\">Hi</div>;", "const view = <div"],
  ["css", "tree-sitter-css.wasm", "body { color: red; }", "body { color: ;"],
  ["php", "tree-sitter-php.wasm", "<?php function greet() { return 'hi'; }", "<?php function greet( {"],
  ["haxe", "tree-sitter-haxe.wasm", "class Main { static function main() { trace('hi'); } }", "class Main { static function main( { }"],
];

for (const [folder, filename, valid, invalid] of cases) {
  const grammar = await WebAssembly.compile(await readFile(new URL(`${folder}/${filename}`, root)));
  const parser = new Parser();
  parser.setLanguage(Language.loadSync(grammar));
  const validTree = parser.parse(valid);
  const invalidTree = parser.parse(invalid);
  if (!validTree || validTree.rootNode.hasError) throw new Error(`${folder} rejected valid syntax.`);
  if (!invalidTree || !invalidTree.rootNode.hasError) throw new Error(`${folder} accepted invalid syntax.`);
  validTree.delete();
  invalidTree.delete();
  parser.delete();
  console.log(`${folder}: valid and invalid syntax recognized`);
}
