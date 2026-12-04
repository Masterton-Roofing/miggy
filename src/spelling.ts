import nspell from "nspell";
import englishAffixes from "../dictionaries/en/index.aff";
import englishDictionary from "../dictionaries/en/index.dic";

export interface SpellingTextSegment {
  text: string;
  line: number;
}

export interface SpellingFinding {
  word: string;
  line: number;
  suggestions: string[];
}

export interface SpellcheckResult {
  wordsChecked: number;
  findings: SpellingFinding[];
  truncated: boolean;
}

const BUILTIN_WORDS = [
  "cloudflare",
  "github",
  "haxe",
  "miggy",
  "miggybot",
  "php",
  "tsx",
  "typescript",
  "webassembly",
  "wrangler",
];
const WORD_PATTERN = /[\p{L}\p{M}][\p{L}\p{M}'’]*/gu;
const IGNORE_WORD_PATTERN = /^[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*$/u;

let checker: ReturnType<typeof nspell> | undefined;

function getChecker(): ReturnType<typeof nspell> {
  checker ??= nspell(englishAffixes, englishDictionary);
  return checker;
}

function blankMatches(source: string, pattern: RegExp): string {
  return source.replace(pattern, (match) => match.replace(/[^\r\n]/g, " "));
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

function removeHtmlEntities(text: string): string {
  return text.replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/gi, " ");
}

export function extractMarkdownSegments(source: string): SpellingTextSegment[] {
  let prose = blankMatches(
    source,
    /^(---|\+\+\+)\r?\n[\s\S]*?\r?\n\1(?:\r?\n|$)/,
  );
  prose = blankMatches(prose, /```[\s\S]*?```|~~~[\s\S]*?~~~/g);
  prose = blankMatches(prose, /`+[^`\r\n]*`+/g);
  prose = blankMatches(prose, /<(script|style|pre|code)\b[^>]*>[\s\S]*?<\/\1\s*>/gi);
  prose = prose.replace(/\]\([^\r\n)]*\)/g, (match) =>
    `]${" ".repeat(match.length - 1)}`
  );
  prose = blankMatches(prose, /https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/gi);
  prose = blankMatches(prose, /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/gi);
  prose = blankMatches(prose, /<[^>]*>/g);

  return prose ? [{ text: prose, line: 1 }] : [];
}

export function extractMarkupSegments(source: string): SpellingTextSegment[] {
  const safeSource = blankMatches(
    source,
    /<(script|style|pre|code)\b[^>]*>[\s\S]*?<\/\1\s*>|<\?php\b[\s\S]*?\?>/gi,
  );
  const segments: SpellingTextSegment[] = [];

  const comments = /<!--([\s\S]*?)-->/g;
  for (const match of safeSource.matchAll(comments)) {
    const text = match[1];
    if (text) {
      segments.push({
        text: removeHtmlEntities(text),
        line: lineAt(source, match.index ?? 0),
      });
    }
  }

  const withoutComments = blankMatches(safeSource, /<!--[\s\S]*?-->/g);
  const visibleText = /(^|>)([^<>]+)(?=<|$)/gm;
  for (const match of withoutComments.matchAll(visibleText)) {
    const text = match[2];
    if (!text) continue;
    const index = (match.index ?? 0) + match[1].length;
    segments.push({ text: removeHtmlEntities(text), line: lineAt(source, index) });
  }

  const attributes =
    /\b(?:alt|title|placeholder|aria-label|aria-description|aria-valuetext|value)\s*=\s*(["'])(.*?)\1/gi;
  for (const match of safeSource.matchAll(attributes)) {
    const text = match[2];
    if (!text) continue;
    const index = (match.index ?? 0) + match[0].indexOf(match[1]) + 1;
    segments.push({ text: removeHtmlEntities(text), line: lineAt(source, index) });
  }

  return segments;
}

export function parseSpellWords(source = ""): {
  words: Set<string>;
  invalidLines: number[];
} {
  const words = new Set(BUILTIN_WORDS);
  const invalidLines: number[] = [];

  source.split(/\r?\n/).forEach((line, index) => {
    const word = line.trim();
    if (!word || word.startsWith("#")) return;
    if (!IGNORE_WORD_PATTERN.test(word)) {
      invalidLines.push(index + 1);
      return;
    }
    words.add(word.toLowerCase());
  });

  return { words, invalidLines };
}

export function checkSpellingSegments(
  segments: SpellingTextSegment[],
  ignoredWords: Set<string>,
  maxWords: number,
  maxFindings: number,
): SpellcheckResult {
  const spell = getChecker();
  const findings: SpellingFinding[] = [];
  const reportedWords = new Set<string>();
  let wordsChecked = 0;
  let truncated = false;

  for (const segment of segments) {
    WORD_PATTERN.lastIndex = 0;
    const text = blankMatches(
      segment.text,
      /https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/gi,
    );
    for (const match of text.matchAll(WORD_PATTERN)) {
      if (wordsChecked >= maxWords) {
        truncated = true;
        break;
      }
      wordsChecked++;

      const word = match[0];
      const normalized = word.toLowerCase();
      if (
        word.length < 3 ||
        word.length > 40 ||
        /^\p{Lu}+$/u.test(word) ||
        /[a-z][A-Z]/.test(word) ||
        ignoredWords.has(normalized) ||
        reportedWords.has(normalized) ||
        spell.correct(word)
      ) continue;

      if (findings.length >= maxFindings) {
        truncated = true;
        break;
      }

      reportedWords.add(normalized);
      const lineOffset = text.slice(0, match.index ?? 0).split("\n").length - 1;
      findings.push({
        word,
        line: segment.line + lineOffset,
        suggestions: spell.suggest(word).slice(0, 3),
      });
    }
    if (truncated) break;
  }

  return { wordsChecked, findings, truncated };
}
