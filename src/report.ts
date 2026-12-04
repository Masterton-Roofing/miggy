
import type {
  GitHubTreeEntry,
  InspectionIssue,
} from "./types";

const MAX_FILES_TO_INSPECT = 300;
const MAX_FILE_SIZE = 1_000_000;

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

function resolveLocalPath(
  sourceFile: string,
  reference: string,
): string | null {
  const value = reference.trim();

  if (
    !value ||
    value.startsWith("#") ||
    value.startsWith("//") ||
    /^(https?:|data:|mailto:|tel:|javascript:)/i.test(value)
  ) {
    return null;
  }

  let path: string;

  try {
    path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }

  if (!path) return null;

  const parts = path.startsWith("/")
    ? []
    : sourceFile.split("/").slice(0, -1);

  for (const part of path.split("/")) {
    if (!part || part === ".") continue;

    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }

    parts.push(part);
  }

  return parts.join("/");
}

function lineAt(content: string, index: number): number {
  return content.slice(0, index).split("\n").length;
}

export async function inspectRepository(
  files: GitHubTreeEntry[],
  getBlob: (sha: string) => Promise<string>,
): Promise<InspectionIssue[]> {
  const issues: InspectionIssue[] = [];
  const filePaths = new Set(
    files.filter((file) => file.type === "blob").map((file) => file.path),
  );

  const candidates = files.filter(
    (file) =>
      file.type === "blob" &&
      /\.(html?|php)$/i.test(file.path),
  );

  if (candidates.length > MAX_FILES_TO_INSPECT) {
    issues.push({
      severity: "warning",
      check: "Repository scan",
      message:
        `Only the first ${MAX_FILES_TO_INSPECT} markup files were inspected.`,
      suggestion: "Consider splitting large scans into smaller batches.",
    });
  }

  for (const file of candidates.slice(0, MAX_FILES_TO_INSPECT)) {
    if ((file.size ?? 0) > MAX_FILE_SIZE) {
      issues.push({
        severity: "warning",
        check: "File inspection",
        file: file.path,
        message: "File was skipped because it exceeds the 1 MB inspection limit.",
      });
      continue;
    }

    let content: string;

    try {
      content = await getBlob(file.sha);
    } catch (error) {
      issues.push({
        severity: "warning",
        check: "File inspection",
        file: file.path,
        message: `Could not retrieve this file: ${
          error instanceof Error ? error.message : "Unknown error"
        }`,
      });
      continue;
    }

    // Inspect image sources, script sources and stylesheet references.
    const referencePattern =
      /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']|<source\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']|<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']|<link\b(?=[^>]*\brel\s*=\s*["']stylesheet["'])[^>]*?\bhref\s*=\s*["']([^"']+)["']/gi;

    for (const match of content.matchAll(referencePattern)) {
      const reference = match[1] ?? match[2] ?? match[3] ?? match[4];
      if (!reference) continue;

      const target = resolveLocalPath(file.path, reference);
      if (target === null) continue;

      if (!filePaths.has(target)) {
        const isImage = Boolean(match[1] || match[2]);
        const isScript = Boolean(match[3]);

        issues.push({
          severity: "error",
          check: isImage
            ? "Missing image"
            : isScript
              ? "Missing JavaScript file"
              : "Missing stylesheet",
          file: file.path,
          line: lineAt(content, match.index ?? 0),
          message: `Referenced file "${reference}" does not exist in this commit.`,
          suggestion: "Check the path, filename and letter casing.",
        });
      }
    }
  }

  return issues;
}

function renderIssue(issue: InspectionIssue): string {
  const severity = escapeHtml(issue.severity.toUpperCase());

  return `
    <article class="issue ${escapeHtml(issue.severity)}">
      <div class="issue-heading">
        <span class="severity">${severity}</span>
        <strong>${escapeHtml(issue.check)}</strong>
      </div>
      ${issue.file ? `<p class="file">${escapeHtml(issue.file)}${
        issue.line ? `:${issue.line}` : ""
      }</p>` : ""}
      <p>${escapeHtml(issue.message)}</p>
      ${
        issue.suggestion
          ? `<p class="suggestion">Suggestion: ${escapeHtml(issue.suggestion)}</p>`
          : ""
      }
    </article>
  `;
}

export function generateReport(
  commitSha: string,
  sender: string,
  fileCount: number,
  issues: InspectionIssue[],
): string {
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.filter((issue) => issue.severity === "warning").length;
  const infos = issues.filter((issue) => issue.severity === "info").length;

  const status = errors > 0
    ? "Issues found"
    : warnings > 0
      ? "Passed with warnings"
      : "All checks passed";

  const issueContent = issues.length
    ? issues.map(renderIssue).join("\n")
    : `<div class="empty">No issues were found by the checks currently enabled.</div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Masterton Worker | Inspection Report</title>
<style>
:root{color-scheme:dark;font-family:system-ui,sans-serif;background:#10141d;color:#e8edf5}
*{box-sizing:border-box}
body{margin:0;padding:32px 18px}
main{max-width:1000px;margin:auto}
header,.panel{background:#1a2230;border:1px solid #303b4d;border-radius:12px;padding:24px;margin-bottom:18px}
h1{margin:0 0 8px;font-size:28px}
h2{font-size:18px;margin:0 0 16px}
.muted,.meta{color:#aab6c7}
.meta{overflow-wrap:anywhere;font-size:13px}
.status{font-size:20px;font-weight:700;margin-top:18px}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:20px}
.stat{background:#111925;padding:16px;border-radius:9px}
.stat strong{display:block;font-size:26px}
.issue{background:#111925;border:1px solid #303b4d;border-left:4px solid #718096;padding:16px;border-radius:8px;margin:12px 0}
.issue.error{border-left-color:#f16c72}
.issue.warning{border-left-color:#e5b454}
.issue.info{border-left-color:#63a9e8}
.issue-heading{display:flex;gap:12px;align-items:center}
.severity{font-size:11px;font-weight:800;letter-spacing:.08em}
.file{color:#9fc8ff;font-family:monospace;overflow-wrap:anywhere}
.suggestion{color:#b9c5d5}
.empty{padding:24px;text-align:center;color:#aab6c7}
code{overflow-wrap:anywhere}
footer{color:#8390a3;font-size:12px;padding:12px}
@media(max-width:600px){.stats{grid-template-columns:1fr}body{padding:16px 10px}}
</style>
</head>
<body>
<main>
<header>
<h1>Masterton Worker</h1>
<p class="muted">Automated repository inspection report</p>
<div class="status">${escapeHtml(status)}</div>
<p class="meta">Inspected commit: <code>${escapeHtml(commitSha)}</code></p>
<p class="meta">Pushed by: ${escapeHtml(sender)}</p>
<p class="meta">Generated: ${escapeHtml(new Date().toISOString())}</p>
<div class="stats">
<div class="stat"><strong>${errors}</strong>Errors</div>
<div class="stat"><strong>${warnings}</strong>Warnings</div>
<div class="stat"><strong>${infos}</strong>Informational</div>
</div>
</header>
<section class="panel">
<h2>Inspection summary</h2>
<p>Repository files discovered: <strong>${fileCount}</strong></p>
<p>Findings: <strong>${issues.length}</strong></p>
</section>
<section class="panel">
<h2>Findings</h2>
${issueContent}
</section>
<footer>
Generated automatically by MiggyBot.
<br>
MiggyBot developed @ Masterton Roofing
</footer>
</main>
</body>
</html>`;
}
