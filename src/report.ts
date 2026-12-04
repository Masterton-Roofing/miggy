import type {
  CheckResult,
  GitHubTreeEntry,
  InspectionIssue,
} from "./types";
import { getSyntaxLanguage, inspectSyntax } from "./syntax";

const MAX_FILES_TO_INSPECT = 300;
const FILES_PER_BLOB_REQUEST = 10;
const MAX_FILE_SIZE = 1_000_000;
const MAX_LARGE_FILE_SIZE = 5_000_000;

function isMarkupPath(path: string): boolean {
  return /\.(?:html?|php|phtml)$/i.test(path);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

export function resolveLocalPath(
  sourceFile: string,
  reference: string,
): string | null {
  const value = reference.trim();
  if (
    !value ||
    value.startsWith("#") ||
    value.startsWith("//") ||
    /^(?:https?:|data:|mailto:|tel:|javascript:)/i.test(value)
  ) return null;

  let path: string;
  try {
    path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
  if (!path) return null;

  const parts = path.startsWith("/") ? [] : sourceFile.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function lineAt(content: string, index: number): number {
  if (index < 0) return 1;
  return content.slice(0, index).split("\n").length;
}

function addAssetReference(
  set: Set<string>,
  sourceFile: string,
  reference: string,
): void {
  const resolved = resolveLocalPath(sourceFile, reference);
  if (resolved) set.add(resolved);
}

export async function inspectRepository(
  files: GitHubTreeEntry[],
  getBlobBatch: (files: GitHubTreeEntry[]) => Promise<Map<string, string>>,
  configuredLanguage?: string,
): Promise<{ issues: InspectionIssue[]; checkResults: CheckResult[]; inspectedFiles: number }> {
  const issues: InspectionIssue[] = [];
  const checkResults: CheckResult[] = [];
  const blobs = files.filter((file) => file.type === "blob");
  const filePaths = new Set(blobs.map((file) => file.path));
  const inspectableFiles = blobs.filter((file) =>
    isMarkupPath(file.path) || getSyntaxLanguage(file.path, configuredLanguage) !== null
  );
  const candidates = inspectableFiles.slice(0, MAX_FILES_TO_INSPECT);
  const referencedAssets = new Set<string>();
  let inspectedFiles = 0;
  const contentByPath = new Map<string, string>();
  const retrievalErrors = new Map<string, string>();
  const syntaxStats = new Map<string, { files: number; inspected: number; errors: number }>();

  for (const file of candidates) {
    const language = getSyntaxLanguage(file.path, configuredLanguage);
    if (!language) continue;
    const stats = syntaxStats.get(language.name) ?? { files: 0, inspected: 0, errors: 0 };
    stats.files++;
    syntaxStats.set(language.name, stats);
  }

  if (blobs.length > 0) {
    for (const file of blobs) {
      if ((file.size ?? 0) === 0) {
        issues.push({
          severity: "warning",
          check: "Empty file",
          file: file.path,
          message: "This file is empty.",
          suggestion: "Remove it if it is not required.",
        });
      } else if ((file.size ?? 0) > MAX_LARGE_FILE_SIZE) {
        issues.push({
          severity: "warning",
          check: "Large file",
          file: file.path,
          message: `File size is ${file.size} bytes.`,
          suggestion: "Compress or split unusually large content where practical.",
        });
      }
    }
  }

  const filesWithinSizeLimit = candidates.filter((file) => (file.size ?? 0) <= MAX_FILE_SIZE);
  for (let offset = 0; offset < filesWithinSizeLimit.length; offset += FILES_PER_BLOB_REQUEST) {
    const batch = filesWithinSizeLimit.slice(offset, offset + FILES_PER_BLOB_REQUEST);
    try {
      const contents = await getBlobBatch(batch);
      for (const file of batch) {
        const content = contents.get(file.path);
        if (content !== undefined) {
          contentByPath.set(file.path, content);
        } else {
          retrievalErrors.set(file.path, "GitHub returned no text content for this file.");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : "Unknown error";
      for (const file of batch) retrievalErrors.set(file.path, message);
    }
  }

  for (const file of candidates) {
    if ((file.size ?? 0) > MAX_FILE_SIZE) {
      issues.push({
        severity: "warning",
        check: "File inspection",
        file: file.path,
        message: "File was skipped because it exceeds the 1 MB inspection limit.",
      });
      continue;
    }

    const content = contentByPath.get(file.path);
    if (content === undefined) {
      issues.push({
        severity: "warning",
        check: "File inspection",
        file: file.path,
        message: `Could not retrieve this file: ${retrievalErrors.get(file.path) ?? "Unknown error"}`,
      });
      continue;
    }
    inspectedFiles++;

    const language = getSyntaxLanguage(file.path, configuredLanguage);
    if (language) {
      const result = await inspectSyntax(file.path, content, configuredLanguage);
      if (!result) throw new Error(`No syntax grammar was selected for ${file.path}.`);
      const stats = syntaxStats.get(result.language);
      if (!stats) throw new Error(`No syntax statistics were initialized for ${file.path}.`);
      stats.inspected++;
      if (result.error) {
        stats.errors++;
        issues.push({
          severity: "error",
          check: `${result.language} syntax`,
          file: file.path,
          line: result.error.line,
          message: `Syntax error detected at column ${result.error.column}.`,
          suggestion: "Check the syntax near this location.",
        });
      }
    }

    if (/\.html?$/i.test(file.path)) {
      if (!/<(!doctype\s+html|html\b)/i.test(content)) {
        issues.push({
          severity: "warning",
          check: "HTML structure",
          file: file.path,
          message: "The document does not begin with a recognizable HTML doctype or html element.",
          suggestion: "Add <!doctype html> and a root <html> element.",
        });
      }
      if (!/<title\b[^>]*>[^<]*\S[^<]*<\/title>/i.test(content)) {
        issues.push({
          severity: "error",
          check: "Missing document title",
          file: file.path,
          line: lineAt(content, content.search(/<title|<head|<html/i)),
          message: "The HTML document has no usable title element.",
          suggestion: "Add a descriptive <title> inside <head>.",
        });
      }

      const idPattern = /\bid\s*=\s*(["'])(.*?)\1/gi;
      const ids = new Map<string, number>();
      for (const match of content.matchAll(idPattern)) {
        const id = match[2];
        const first = ids.get(id);
        if (first !== undefined) {
          issues.push({
            severity: "error",
            check: "Duplicate HTML ID",
            file: file.path,
            line: lineAt(content, match.index ?? 0),
            message: `Duplicate id "${id}" (first occurrence at line ${first}).`,
            suggestion: "Use unique ID values or a class for repeated elements.",
          });
        } else {
          ids.set(id, lineAt(content, match.index ?? 0));
        }
      }

      const imgPattern = /<img\b[^>]*>/gi;
      for (const match of content.matchAll(imgPattern)) {
        const tag = match[0];
        if (!/\balt\s*=/i.test(tag)) {
          issues.push({
            severity: "error",
            check: "Missing image alt",
            file: file.path,
            line: lineAt(content, match.index ?? 0),
            message: "An img element is missing its alt attribute.",
            suggestion: "Add meaningful alt text, or alt=\"\" for decorative images.",
          });
        }
        const src = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(tag);
        if (src) addAssetReference(referencedAssets, file.path, src[2]);
      }
    }

    if (isMarkupPath(file.path)) {
      const referencePattern =
        /<img\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1|<source\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\3|<script\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\5|<link\b(?=[^>]*\brel\s*=\s*(["'])stylesheet\1)[^>]*?\bhref\s*=\s*(["'])(.*?)\7/gi;

      for (const match of content.matchAll(referencePattern)) {
        const reference = match[2] ?? match[4] ?? match[6] ?? match[8];
        if (!reference) continue;
        const target = resolveLocalPath(file.path, reference);
        if (!target) continue;
        addAssetReference(referencedAssets, file.path, reference);

        if (!filePaths.has(target)) {
          const check = match[2] || match[4]
            ? "Missing image"
            : match[6]
              ? "Missing JavaScript file"
              : "Missing stylesheet";
          issues.push({
            severity: "error",
            check,
            file: file.path,
            line: lineAt(content, match.index ?? 0),
            message: `Referenced file "${reference}" does not exist in this commit.`,
            suggestion: "Check the path, filename and letter casing.",
          });
        } else if (blobs.find((entry) => entry.path === target)?.type !== "blob") {
          issues.push({
            severity: "warning",
            check: "Suspicious asset reference",
            file: file.path,
            line: lineAt(content, match.index ?? 0),
            message: `"${reference}" resolves to a directory or non-file path.`,
          });
        }
      }
    }
  }

  if (inspectableFiles.length > MAX_FILES_TO_INSPECT) {
    issues.push({
      severity: "warning",
      check: "Repository scan",
      message: `Only the first ${MAX_FILES_TO_INSPECT} supported source and markup files were inspected.`,
      suggestion: "Split large repositories or increase the inspection limit.",
    });
  }

  if (syntaxStats.size === 0) {
    checkResults.push({
      name: "Language syntax",
      status: "unavailable",
      summary: "No supported source files were found for syntax checking.",
    });
  } else {
    for (const [language, stats] of syntaxStats) {
      const status = stats.errors > 0
        ? "failed"
        : stats.inspected === 0
          ? "warning"
          : stats.inspected < stats.files
            ? "warning"
            : "passed";
      checkResults.push({
        name: `${language} syntax`,
        status,
        summary: `${stats.inspected} of ${stats.files} ${language} files were syntax-checked; ${stats.errors} syntax errors were found.`,
      });
    }
  }

  const assetPaths = blobs.filter((file) => /\.(?:png|jpe?g|gif|svg|webp|avif|ico|css|js)$/i.test(file.path));
  for (const asset of assetPaths) {
    if (!referencedAssets.has(asset.path)) {
      // Report assets as informational rather than declaring every unreferenced asset unused.
      issues.push({
        severity: "info",
        check: "Potentially unused asset",
        file: asset.path,
        message: "This asset was not referenced by any inspected markup file.",
        suggestion: "Confirm it is used by dynamic code or remove it if obsolete.",
      });
    }
  }

  checkResults.push({
    name: "Local assets",
    status: issues.some((issue) => issue.check.startsWith("Missing")) ? "failed" : "passed",
    summary: "Local image, stylesheet and JavaScript references were resolved against the inspected commit.",
  });
  checkResults.push({
    name: "HTML structure",
    status: issues.some((issue) => issue.check.includes("HTML") || issue.check.includes("title") || issue.check.includes("alt")) ? "failed" : "passed",
    summary: "Basic document structure, titles, alt attributes and duplicate IDs were checked.",
  });
  checkResults.push({
    name: "Repository hygiene",
    status: issues.some((issue) => issue.check === "Empty file" || issue.check === "Large file") ? "warning" : "passed",
    summary: "Empty files and unusually large files were identified.",
  });
  checkResults.push({
    name: "Spelling",
    status: "unavailable",
    summary: "A reliable Worker-compatible spelling checker and project dictionary are not configured.",
  });

  return { issues, checkResults, inspectedFiles };
}

function renderIssue(issue: InspectionIssue): string {
  return `
    <li>
      <strong>${escapeHtml(issue.severity.toUpperCase())}: ${escapeHtml(issue.check)}</strong>
      ${issue.file ? `<p>${escapeHtml(issue.file)}${issue.line ? `:${issue.line}` : ""}</p>` : ""}
      <p>${escapeHtml(issue.message)}</p>
      ${issue.suggestion ? `<p><strong>Suggested fix:</strong> ${escapeHtml(issue.suggestion)}</p>` : ""}
    </li>`;
}

export function generateReport(options: {
  commitSha: string;
  sender: string;
  author: string;
  project?: string;
  language?: string;
  fileCount: number;
  inspectedFiles: number;
  issues: InspectionIssue[];
  checkResults: CheckResult[];
  timestamp?: string;
}): string {
  const { commitSha, sender, author, project, language, fileCount, inspectedFiles, issues, checkResults } = options;
  const timestamp = options.timestamp ?? new Date().toISOString();
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.filter((issue) => issue.severity === "warning").length;
  const infos = issues.filter((issue) => issue.severity === "info").length;
  const status = errors > 0
    ? "Issues found"
    : warnings > 0 || checkResults.some((check) => check.status === "warning")
      ? "Passed with warnings"
      : "Passed";

  const issueContent = issues.length
    ? `<ul>${issues.map(renderIssue).join("\n")}</ul>`
    : `<p><strong>All implemented checks passed.</strong> No issues were found.</p>`;
  const checks = checkResults.map((check) => `
    <li>
      <strong>${escapeHtml(check.name)} (${escapeHtml(check.status.toUpperCase())})</strong>
      <p>${escapeHtml(check.summary)}</p>
    </li>`).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MiggyBot Inspection Report</title>
</head>
<body>
<h1>MiggyBot Inspection Report</h1>
<p><strong>Status:</strong> ${escapeHtml(status)}</p>
<h2>Commit</h2>
<p>Inspected commit: <code>${escapeHtml(commitSha)}</code></p>
<p>Commit author or push sender: ${escapeHtml(author || sender)}</p>
<p>Push sender: ${escapeHtml(sender)}</p>
${project ? `<p>Project: ${escapeHtml(project)}</p>` : ""}
${language ? `<p>Configured language: ${escapeHtml(language)}</p>` : ""}
<p>Generated in UTC: ${escapeHtml(timestamp)}</p>
<h2>Summary</h2>
<ul>
<li>Files discovered: ${fileCount}</li>
<li>Files inspected: ${inspectedFiles}</li>
<li>Errors: ${errors}</li>
<li>Warnings: ${warnings}</li>
<li>Informational findings: ${infos}</li>
</ul>
<h2>Check results</h2>
<ul>${checks}</ul>
<h2>Findings</h2>
${issueContent}
<p>Generated automatically by MiggyBot. MiggyBot developed @ Masterton Roofing.</p>
</body>
</html>`;
}
