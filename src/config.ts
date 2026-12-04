import { parse } from "yaml";
import type { MiggyProjectConfig } from "./types";

export class MiggyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MiggyConfigError";
  }
}

export function parseMiggyConfig(
  yamlText: string,
  repository: string,
): MiggyProjectConfig {
  let value: unknown;
  try {
    value = parse(yamlText);
  } catch {
    throw new MiggyConfigError("Invalid .miggy/miggy.yml YAML");
  }

  if (!value || typeof value !== "object") {
    throw new MiggyConfigError("Miggy configuration must be a YAML object");
  }

  const config = value as Record<string, unknown>;
  const project = typeof config.project === "string" ? config.project.trim() : "";
  const language = typeof config.language === "string" ? config.language.trim() : "";
  const branch = typeof config.branch === "string" ? config.branch.trim() : "";
  const enabled = config.enabled !== false;

  if (!project || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(project)) {
    throw new MiggyConfigError("Miggy project must be a valid owner/repository name");
  }
  if (project.toLowerCase() !== repository.toLowerCase()) {
    throw new MiggyConfigError("Miggy project does not match the webhook repository");
  }
  if (!language) {
    throw new MiggyConfigError("Miggy language is required");
  }
  if (!branch || !/^[A-Za-z0-9._/-]+$/.test(branch) || branch.includes("..")) {
    throw new MiggyConfigError("Miggy branch is invalid");
  }

  return { project, language, branch, enabled };
}
