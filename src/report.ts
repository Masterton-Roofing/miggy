import type {
  CheckResult,
  GitHubTreeEntry,
  InspectionIssue,
} from "./types";

const MAX_FILES_TO_INSPECT = 300;
const FILES_PER_BLOB_REQUEST = 10;
const MAX_FILE_SIZE = 1_000_000;
const MAX_LARGE_FILE_SIZE = 5_000_000;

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
): Promise<{ issues: InspectionIssue[]; checkResults: CheckResult[]; inspectedFiles: number }> {
  const issues: InspectionIssue[] = [];
  const checkResults: CheckResult[] = [];
  const blobs = files.filter((file) => file.type === "blob");
  const filePaths = new Set(blobs.map((file) => file.path));
  const markup = blobs.filter((file) => /\.(?:html?|php)$/i.test(file.path));
  const candidates = markup.slice(0, MAX_FILES_TO_INSPECT);
  const referencedAssets = new Set<string>();
  let markupInspected = 0;
  const contentByPath = new Map<string, string>();
  const retrievalErrors = new Map<string, string>();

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

  const inspectable = candidates.filter((file) => (file.size ?? 0) <= MAX_FILE_SIZE);
  for (let offset = 0; offset < inspectable.length; offset += FILES_PER_BLOB_REQUEST) {
    const batch = inspectable.slice(offset, offset + FILES_PER_BLOB_REQUEST);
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
    markupInspected++;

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

  if (markup.length > MAX_FILES_TO_INSPECT) {
    issues.push({
      severity: "warning",
      check: "Repository scan",
      message: `Only the first ${MAX_FILES_TO_INSPECT} markup files were inspected.`,
      suggestion: "Split large repositories or increase the inspection limit.",
    });
  }

  if (markup.some((file) => /\.php$/i.test(file.path))) {
    checkResults.push({
      name: "PHP syntax",
      status: "unavailable",
      summary: "PHP syntax checking was not run because no pure-TypeScript PHP parser is available in this Worker.",
    });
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

  return { issues, checkResults, inspectedFiles: markupInspected };
}

function renderIssue(issue: InspectionIssue): string {
  return `
    <article class="issue ${escapeHtml(issue.severity)}">
      <div class="issue-heading">
        <span class="severity">${escapeHtml(issue.severity.toUpperCase())}</span>
        <strong>${escapeHtml(issue.check)}</strong>
      </div>
      ${issue.file ? `<p class="file">${escapeHtml(issue.file)}${issue.line ? `:${issue.line}` : ""}</p>` : ""}
      <p>${escapeHtml(issue.message)}</p>
      ${issue.suggestion ? `<p class="suggestion"><strong>Suggested fix:</strong> ${escapeHtml(issue.suggestion)}</p>` : ""}
    </article>`;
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
    ? issues.map(renderIssue).join("\n")
    : `<div class="empty"><strong>All implemented checks passed.</strong><br>No issues were found.</div>`;
  const checks = checkResults.map((check) => `
    <article class="check ${escapeHtml(check.status)}">
      <div><strong>${escapeHtml(check.name)}</strong></div>
      <span class="check-status">${escapeHtml(check.status.toUpperCase())}</span>
      <p>${escapeHtml(check.summary)}</p>
    </article>`).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Masterton Worker - Inspection Report</title>
<style>
:root{color-scheme:dark;font-family:system-ui,-apple-system,sans-serif;background:#0e1621;color:#edf3fa}
*{box-sizing:border-box}body{margin:0;padding:32px 16px}main{max-width:1000px;margin:auto}
header,.panel{background:#172434;border:1px solid #304258;border-radius:12px;padding:24px;margin-bottom:18px}
h1{margin:0 0 8px;font-size:28px}h2{font-size:19px;margin:0 0 16px}.muted,.meta{color:#b7c4d4}
.meta{overflow-wrap:anywhere;font-size:13px}.status{font-size:22px;font-weight:800;margin-top:18px;color:#67d4a1}
.status:where(.issues){color:#ff858b}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:20px}
.stat{background:#101a27;padding:16px;border-radius:9px}.stat strong{display:block;font-size:26px}
.issue,.check{background:#101a27;border:1px solid #304258;border-left:4px solid #718096;padding:16px;border-radius:8px;margin:12px 0}
.issue.error{border-left-color:#ff858b}.issue.warning,.check.warning{border-left-color:#e6b85c}.issue.info{border-left-color:#67b7ef}
.check.passed{border-left-color:#67d4a1}.check.failed{border-left-color:#ff858b}.check.unavailable{border-left-color:#9da9ba}
.issue-heading{display:flex;gap:12px;align-items:center}.severity,.check-status{font-size:11px;font-weight:800;letter-spacing:.08em}
.file{color:#9fc8ff;font-family:monospace;overflow-wrap:anywhere}.suggestion{color:#d1dae6}.empty{padding:24px;text-align:center;color:#b7c4d4}
footer{color:#98a8bb;font-size:12px;padding:12px}@media(max-width:650px){.stats{grid-template-columns:repeat(2,1fr)}body{padding:16px 8px}}
</style>
</head>
<body><main>
<header>
<h1>Masterton Worker</h1>
<p class="muted">Automated repository inspection report</p>
<div class="status">${escapeHtml(status)}</div>
<p class="meta">This report describes inspected commit <code>${escapeHtml(commitSha)}</code>. It may differ from the latest master commit.</p>
<p class="meta">Commit author or push sender: ${escapeHtml(author || sender)}</p>
<p class="meta">Push sender: ${escapeHtml(sender)}</p>
${project ? `<p class="meta">Project: ${escapeHtml(project)}</p>` : ""}
${language ? `<p class="meta">Configured language: ${escapeHtml(language)}</p>` : ""}
<p class="meta">Generated in UTC: ${escapeHtml(timestamp)}</p>
<div class="stats">
<div class="stat"><strong>${fileCount}</strong>Files discovered</div>
<div class="stat"><strong>${inspectedFiles}</strong>Files inspected</div>
<div class="stat"><strong>${errors}</strong>Errors</div>
<div class="stat"><strong>${warnings}</strong>Warnings</div>
</div>
<p class="meta">${infos} informational findings</p>
</header>
<section class="panel"><h2>Check results</h2>${checks}</section>
<section class="panel"><h2>Every issue</h2>${issueContent}</section>
<footer>Generated automatically by MiggyBot. MiggyBot developed @ Masterton Roofing.</footer>
</main></body></html>`;
}
