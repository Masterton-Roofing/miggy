import { Language, Parser, type Node, type Tree } from "web-tree-sitter";
import treeSitterRuntime from "web-tree-sitter/web-tree-sitter.wasm";
import cGrammar from "../grammars/c/tree-sitter-c.wasm";
import cppGrammar from "../grammars/cpp/tree-sitter-cpp.wasm";
import cssGrammar from "../grammars/css/tree-sitter-css.wasm";
import haxeGrammar from "../grammars/haxe/tree-sitter-haxe.wasm";
import javaGrammar from "../grammars/java/tree-sitter-java.wasm";
import phpGrammar from "../grammars/php/tree-sitter-php.wasm";
import pythonGrammar from "../grammars/python/tree-sitter-python.wasm";
import tsxGrammar from "../grammars/typescript/tree-sitter-tsx.wasm";
import typescriptGrammar from "../grammars/typescript/tree-sitter-typescript.wasm";
import type { SpellingTextSegment } from "./spelling";

const grammars = {
  c: { name: "C", wasm: cGrammar },
  cpp: { name: "C++", wasm: cppGrammar },
  css: { name: "CSS", wasm: cssGrammar },
  haxe: { name: "Haxe", wasm: haxeGrammar },
  java: { name: "Java", wasm: javaGrammar },
  php: { name: "PHP", wasm: phpGrammar },
  python: { name: "Python", wasm: pythonGrammar },
  typescriptTsx: { name: "TypeScript", wasm: tsxGrammar },
  typescript: { name: "TypeScript", wasm: typescriptGrammar },
} as const;

type GrammarId = keyof typeof grammars;

const grammarByExtension: Record<string, GrammarId> = {
  c: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  css: "css",
  haxe: "haxe",
  hx: "haxe",
  java: "java",
  php: "php",
  phtml: "php",
  py: "python",
  pyw: "python",
  pyi: "python",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescriptTsx",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  "h++": "cpp",
};

let parserInitialization: Promise<void> | undefined;
const loadedGrammars = new Map<GrammarId, Language>();

export interface SyntaxLanguage {
  id: GrammarId;
  name: string;
}

export interface SyntaxErrorLocation {
  line: number;
  column: number;
}

export function getSyntaxLanguage(
  path: string,
  configuredLanguage?: string,
): SyntaxLanguage | null {
  const filename = path.slice(path.lastIndexOf("/") + 1);
  const extension = filename.includes(".")
    ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase()
    : "";
  const id = extension === "h"
    ? /(?:c\+\+|cpp|c plus plus|cplusplus)/i.test(configuredLanguage ?? "")
      ? "cpp"
      : "c"
    : grammarByExtension[extension];

  return id ? { id, name: grammars[id].name } : null;
}

async function initializeParser(): Promise<void> {
  parserInitialization ??= Parser.init({
    instantiateWasm(
      imports: WebAssembly.Imports,
      receiveInstance: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
    ) {
      const instance = new WebAssembly.Instance(treeSitterRuntime, imports);
      receiveInstance(instance, treeSitterRuntime);
      return instance.exports;
    },
  });
  await parserInitialization;
}

function getGrammar(id: GrammarId): Language {
  let grammar = loadedGrammars.get(id);
  if (!grammar) {
    grammar = Language.loadSync(grammars[id].wasm);
    loadedGrammars.set(id, grammar);
  }
  return grammar;
}

function firstErrorLocation(root: Node): SyntaxErrorLocation | null {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.isError || node.isMissing) {
      return {
        line: node.startPosition.row + 1,
        column: node.startPosition.column + 1,
      };
    }

    for (let index = node.childCount - 1; index >= 0; index--) {
      const child = node.child(index);
      if (child && child.hasError) pending.push(child);
    }
  }
  return null;
}

function extractSpellingSegments(root: Node): SpellingTextSegment[] {
  const segments: SpellingTextSegment[] = [];
  const pending = [root];

  while (pending.length > 0) {
    const node = pending.pop()!;
    const type = node.type.toLowerCase();
    if (type.includes("comment")) {
      segments.push({ text: node.text, line: node.startPosition.row + 1 });
      continue;
    }

    if (
      node.childCount === 0 &&
      (type.includes("string") || type === "jsx_text")
    ) {
      segments.push({ text: node.text, line: node.startPosition.row + 1 });
      continue;
    }

    for (let index = node.childCount - 1; index >= 0; index--) {
      const child = node.child(index);
      if (child) pending.push(child);
    }
  }

  return segments;
}

export async function inspectSyntax(
  path: string,
  source: string,
  configuredLanguage?: string,
): Promise<{
  language: string;
  error: SyntaxErrorLocation | null;
  spellingSegments: SpellingTextSegment[];
} | null> {
  const language = getSyntaxLanguage(path, configuredLanguage);
  if (!language) return null;

  await initializeParser();
  const parser = new Parser();
  let tree: Tree | null = null;
  try {
    parser.setLanguage(getGrammar(language.id));
    tree = parser.parse(source);
    if (!tree) throw new Error(`Tree-sitter returned no syntax tree for ${path}.`);
    const root = tree.rootNode;
    return {
      language: language.name,
      error: root.hasError
        ? firstErrorLocation(root) ?? {
            line: root.startPosition.row + 1,
            column: root.startPosition.column + 1,
          }
        : null,
      spellingSegments: extractSpellingSegments(root),
    };
  } finally {
    tree?.delete();
    parser.delete();
  }
}
