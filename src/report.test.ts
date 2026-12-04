import { afterEach, describe, expect, it, vi } from "vitest";
import { generateReport, inspectRepository, resolveLocalPath } from "./report";
import { verifyGitHubSignature } from "./security";
import { isBotCommit } from "./webhook";
import type { GitHubTreeEntry } from "./types";
import { GitHubApiError, GitHubClient, GitReferenceConflictError } from "./github";
import type { Env } from "./types";
import { parseMiggyConfig, MiggyConfigError } from "./config";

vi.mock("./syntax", () => {
  const names: Record<string, string> = {
    c: "C",
    cc: "C++",
    cpp: "C++",
    css: "CSS",
    hx: "Haxe",
    java: "Java",
    php: "PHP",
    py: "Python",
    ts: "TypeScript",
    tsx: "TypeScript",
  };
  const getSyntaxLanguage = (path: string) => {
    const extension = path.split(".").pop()?.toLowerCase() ?? "";
    const name = names[extension];
    return name ? { id: extension, name } : null;
  };

  return {
    getSyntaxLanguage,
    inspectSyntax: async (path: string, source: string) => {
      const language = getSyntaxLanguage(path);
      return language
        ? {
            language: language.name,
            error: source.includes("syntax-error") ? { line: 2, column: 4 } : null,
            spellingSegments: [],
          }
        : null;
    },
  };
});

vi.mock("./spelling", () => {
  const parseSpellWords = (source = "") => {
    const words = new Set<string>();
    const invalidLines: number[] = [];
    source.split(/\r?\n/).forEach((line, index) => {
      const word = line.trim().toLowerCase();
      if (!word || word.startsWith("#")) return;
      if (!/^[a-z]+$/.test(word)) {
        invalidLines.push(index + 1);
        return;
      }
      words.add(word);
    });
    return { words, invalidLines };
  };

  return {
    extractMarkdownSegments: (text: string) => [{ text, line: 1 }],
    extractMarkupSegments: () => [],
    parseSpellWords,
    checkSpellingSegments: (segments: Array<{ text: string; line: number }>, ignoredWords: Set<string>) => {
      const findings: Array<{ word: string; line: number; suggestions: string[] }> = [];
      for (const segment of segments) {
        for (const match of segment.text.matchAll(/\b(?:mispelled|wrng)\b/gi)) {
          const word = match[0];
          if (ignoredWords.has(word.toLowerCase())) continue;
          findings.push({
            word,
            line: segment.line + segment.text.slice(0, match.index ?? 0).split("\n").length - 1,
            suggestions: word.toLowerCase() === "wrng" ? ["wrong"] : ["misspelled"],
          });
        }
      }
      return {
        wordsChecked: segments.reduce((count, segment) => count + (segment.text.match(/\b\w+\b/g)?.length ?? 0), 0),
        findings,
        truncated: false,
      };
    },
  };
});

describe(".miggy/miggy.yml configuration", () => {
  it("parses project, language, branch and enabled state", () => {
    expect(parseMiggyConfig(
      "project: owner/project\nlanguage: PHP\nbranch: main\nenabled: true\n",
      "owner/project",
    )).toEqual({
      project: "owner/project",
      language: "PHP",
      branch: "main",
      enabled: true,
    });
  });

  it("rejects configuration for another project", () => {
    expect(() => parseMiggyConfig(
      "project: owner/other\nlanguage: JavaScript\nbranch: main\n",
      "owner/project",
    )).toThrow(MiggyConfigError);
  });
});

afterEach(() => vi.restoreAllMocks());

describe("local asset path resolution", () => {
  it("resolves relative and absolute paths", () => {
    expect(resolveLocalPath("pages/about.html", "../images/photo.jpg")).toBe("images/photo.jpg");
    expect(resolveLocalPath("pages/about.html", "/images/photo.jpg")).toBe("images/photo.jpg");
  });

  it("ignores external, fragment and data URLs", () => {
    expect(resolveLocalPath("index.html", "https://example.com/a.png")).toBeNull();
    expect(resolveLocalPath("index.html", "data:image/png;base64,x")).toBeNull();
    expect(resolveLocalPath("index.html", "#hero")).toBeNull();
  });
});

describe("bot commit detection", () => {
  it("detects the exact automation trailer", () => {
    expect(isBotCommit({
      head_commit: { message: "Update report\n\nAutomated-By: Masterton Worker" },
    })).toBe(true);
  });

  it("does not detect ordinary text", () => {
    expect(isBotCommit({ head_commit: { message: "Fix migration" } })).toBe(false);
  });
});

describe("webhook signatures", () => {
  it("accepts a valid signature", async () => {
    const body = '{"zen":"ok"}';
    const secret = "test-secret";
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
    await expect(verifyGitHubSignature(secret, body, `sha256=${hex}`)).resolves.toBe(true);
  });

  it("rejects an invalid signature", async () => {
    await expect(verifyGitHubSignature("secret", "body", "sha256=0000")).resolves.toBe(false);
  });
});

describe("repository inspection and reports", () => {
  it("detects missing assets and HTML problems", async () => {
    const files: GitHubTreeEntry[] = [
      { path: "index.html", mode: "100644", type: "blob", sha: "1".repeat(40), size: 200 },
      { path: "style.css", mode: "100644", type: "blob", sha: "2".repeat(40), size: 20 },
    ];
    const result = await inspectRepository(files, async () =>
      new Map([[
        "index.html",
        '<html><head></head><body><img src="./missing.png"><link rel="stylesheet" href="/style.css"></body></html>',
      ]]),
    );
    expect(result.issues.some((issue) => issue.check === "Missing image")).toBe(true);
    expect(result.issues.some((issue) => issue.check === "Missing document title")).toBe(true);
    expect(result.issues.some((issue) => issue.check === "Missing image alt")).toBe(true);
  });

  it("retrieves markup in bounded batches", async () => {
    const files: GitHubTreeEntry[] = Array.from({ length: 11 }, (_, index) => ({
      path: `page-${index}.php`,
      mode: "100644",
      type: "blob",
      sha: String(index).padStart(40, "0"),
      size: 20,
    }));
    const batches: number[] = [];

    const result = await inspectRepository(files, async (batch) => {
      batches.push(batch.length);
      return new Map(batch.map((file) => [file.path, "<?php echo 'ok';"]));
    });

    expect(batches).toEqual([10, 1]);
    expect(result.inspectedFiles).toBe(11);
  });

  it("reports syntax errors and their locations for supported source files", async () => {
    const file: GitHubTreeEntry = {
      path: "src/main.py",
      mode: "100644",
      type: "blob",
      sha: "3".repeat(40),
      size: 30,
    };
    const result = await inspectRepository(
      [file],
      async () => new Map([[file.path, "def main():\n  syntax-error"]]),
      "Python",
    );

    expect(result.issues).toContainEqual(expect.objectContaining({
      check: "Python syntax",
      file: "src/main.py",
      line: 2,
      message: "Syntax error detected at column 4.",
    }));
    expect(result.checkResults).toContainEqual(expect.objectContaining({
      name: "Python syntax",
      status: "failed",
    }));
  });

  it("checks Markdown prose and respects the repository ignore-word list", async () => {
    const files: GitHubTreeEntry[] = [
      { path: "README.md", mode: "100644", type: "blob", sha: "4".repeat(40), size: 40 },
      { path: ".miggy/spell-words.txt", mode: "100644", type: "blob", sha: "5".repeat(40), size: 10 },
    ];
    let fetchedPaths: string[] = [];
    const result = await inspectRepository(files, async (batch) => {
      fetchedPaths = batch.map((file) => file.path);
      return new Map([
        ["README.md", "Mispelled wrng text"],
        [".miggy/spell-words.txt", "mispelled"],
      ]);
    });

    expect(fetchedPaths).toContain(".miggy/spell-words.txt");
    expect(result.inspectedFiles).toBe(1);
    expect(result.issues).toContainEqual(expect.objectContaining({
      check: "Spelling",
      file: "README.md",
      message: 'Possible misspelling: "wrng".',
      suggestion: 'Did you mean "wrong"?',
    }));
    expect(result.issues.some((issue) => issue.message.includes("mispelled"))).toBe(false);
    expect(result.checkResults).toContainEqual(expect.objectContaining({
      name: "Spelling",
      status: "warning",
    }));
  });

  it("escapes report content and supports clean reports", () => {
    const report = generateReport({
      commitSha: "a".repeat(40),
      sender: '<script>alert("x")</script>',
      author: "<b>Author</b>",
      fileCount: 2,
      inspectedFiles: 1,
      issues: [],
      checkResults: [{ name: "HTML", status: "passed", summary: "No issues" }],
      timestamp: "2026-12-04T00:00:00.000Z",
    });
    expect(report).toContain("All implemented checks passed.");
    expect(report).not.toContain("<style>");
    expect(report).toContain("<ul>");
    expect(report).not.toContain("<script>alert");
    expect(report).toContain("&lt;script&gt;");
  });

  it("reports issues when findings exist", () => {
    const report = generateReport({
      commitSha: "b".repeat(40),
      sender: "sender",
      author: "author",
      fileCount: 1,
      inspectedFiles: 1,
      issues: [{ severity: "error", check: "Missing image", file: "index.html", message: "Missing photo.jpg" }],
      checkResults: [{ name: "Local assets", status: "failed", summary: "Missing asset" }],
    });
    expect(report).toContain("Issues found");
    expect(report).toContain("Missing photo.jpg");
  });
});

describe("GitHub publishing", () => {
  const env = {
    GITHUB_TOKEN: "test-token",
  } as Env;

  it("fetches multiple blobs with one GraphQL request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: {
        repository: {
          blob0: { text: "<html></html>" },
          blob1: { text: "<?php echo 'ok';" },
        },
      },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new GitHubClient(env, "owner/project");
    const commitSha = "a".repeat(40);

    const contents = await client.getBlobBatch(commitSha, [
      { path: "index.html", mode: "100644", type: "blob", sha: "b".repeat(40) },
      { path: "pages/about.php", mode: "100644", type: "blob", sha: "c".repeat(40) },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.github.com/graphql");
    const requestBody = JSON.parse(String(init.body));
    expect(requestBody.variables).toEqual({
      owner: "owner",
      name: "project",
      expression0: `${commitSha}:index.html`,
      expression1: `${commitSha}:pages/about.php`,
    });
    expect(contents.get("index.html")).toBe("<html></html>");
    expect(contents.get("pages/about.php")).toBe("<?php echo 'ok';");
  });

  it("moves a legacy root report into .miggy", async () => {
    let updatedTree: { tree: Array<Record<string, unknown>> } | undefined;
    const fetchMock = vi.fn().mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: "1".repeat(40) } }), { status: 200 });
      }
      if (input.includes("/commits/")) {
        return new Response(JSON.stringify({
          sha: "1".repeat(40),
          commit: { tree: { sha: "2".repeat(40) } },
        }), { status: 200 });
      }
      if (input.endsWith(`/git/trees/${"2".repeat(40)}?recursive=1`)) {
        return new Response(JSON.stringify({
          sha: "2".repeat(40),
          truncated: false,
          tree: [{
            path: "MIGGY-OUT.html",
            mode: "100644",
            type: "blob",
            sha: "3".repeat(40),
          }],
        }), { status: 200 });
      }
      if (input.endsWith("/git/blobs") && init?.method === "POST") {
        return new Response(JSON.stringify({ sha: "4".repeat(40) }), { status: 201 });
      }
      if (input.endsWith("/git/trees") && init?.method === "POST") {
        updatedTree = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ sha: "5".repeat(40) }), { status: 201 });
      }
      if (input.endsWith("/git/commits") && init?.method === "POST") {
        return new Response(JSON.stringify({ sha: "6".repeat(40) }), { status: 201 });
      }
      if (input.endsWith("/git/refs/heads/main") && init?.method === "PATCH") {
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await new GitHubClient(env, "owner/project", "main")
      .publishReport("<!doctype html><html></html>", "7".repeat(40));

    expect(result).toEqual({ commitSha: "6".repeat(40), duplicate: false });
    expect(updatedTree?.tree).toContainEqual({
      path: ".miggy/MIGGY-OUT.html",
      mode: "100644",
      type: "blob",
      sha: "4".repeat(40),
    });
    expect(updatedTree?.tree).toContainEqual({
      path: "MIGGY-OUT.html",
      mode: "100644",
      type: "blob",
      sha: null,
    });
  });

  it("suppresses an identical report", async () => {
    const report = "<!doctype html><html></html>";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ object: { sha: "1".repeat(40) } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        sha: "1".repeat(40),
        commit: { tree: { sha: "2".repeat(40) } },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        sha: "2".repeat(40),
        truncated: false,
        tree: [{ path: ".miggy/MIGGY-OUT.html", mode: "100644", type: "blob", sha: "3".repeat(40) }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        sha: "3".repeat(40),
        size: report.length,
        encoding: "base64",
        content: btoa(report),
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await new GitHubClient(env, "owner/project", "main").publishReport(report, "4".repeat(40));
    expect(result).toEqual({ commitSha: "1".repeat(40), duplicate: true });
  });

  it("maps GitHub API errors to bounded errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response("sensitive response body", { status: 403 }),
    ));
    await expect(new GitHubClient(env, "owner/project", "main").getBranch()).rejects.toBeInstanceOf(GitHubApiError);
  });

  it("retries a reference update conflict and then throws a bounded conflict", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.includes("/git/ref/heads/main")) {
        return new Response(JSON.stringify({ object: { sha: "1".repeat(40) } }), { status: 200 });
      }
      if (input.includes("/commits/")) {
        return new Response(JSON.stringify({
          sha: "1".repeat(40),
          commit: { tree: { sha: "2".repeat(40) } },
        }), { status: 200 });
      }
      if (input.includes("/git/trees/2")) {
        return new Response(JSON.stringify({ sha: "2".repeat(40), truncated: false, tree: [] }), { status: 200 });
      }
      if (input.endsWith("/git/blobs") && init?.method === "POST") {
        return new Response(JSON.stringify({ sha: "3".repeat(40) }), { status: 201 });
      }
      if (input.endsWith("/git/trees") && init?.method === "POST") {
        return new Response(JSON.stringify({ sha: "5".repeat(40) }), { status: 201 });
      }
      if (input.endsWith("/git/commits") && init?.method === "POST") {
        return new Response(JSON.stringify({ sha: "6".repeat(40) }), { status: 201 });
      }
      if (input.includes("/git/refs/heads/main") && init?.method === "PATCH") {
        return new Response("{}", { status: 409 });
      }
      return new Response("{}", { status: 404 });
    }));

    await expect(new GitHubClient(env, "owner/project", "main").publishReport("<html></html>", "4".repeat(40)))
      .rejects.toBeInstanceOf(GitReferenceConflictError);
  });
});
