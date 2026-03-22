import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { parse as parseYaml } from "yaml";

// ── Types ──────────────────────────────────────────────────────────

export interface ProjectConfig {
  name?: string;
  repo: string;
  description?: string;
  tools?: string[];
  max_turns?: number;
  timeout?: number;
  system_prompt?: string;
  memory_file?: string;
}

export interface DefaultsConfig {
  tools?: string[];
  max_turns?: number;
  timeout?: number;
}

export interface TelegramConfig {
  bot_token: string;
  allowed_users?: number[];
}

export interface RawConfig {
  telegram: TelegramConfig;
  defaults?: DefaultsConfig;
  projects?: Record<string, ProjectConfig>;
}

// ── Project ────────────────────────────────────────────────────────

export class Project {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly description: string;
  readonly tools: string[];
  readonly maxTurns: number;
  readonly timeout: number;
  readonly systemPrompt?: string;
  readonly memoryFile?: string;

  constructor(id: string, config: ProjectConfig, defaults: DefaultsConfig = {}) {
    this.id = id;
    this.name = config.name ?? id.charAt(0).toUpperCase() + id.slice(1);
    this.repo = config.repo;
    this.description = config.description ?? "";
    this.tools = config.tools ?? defaults.tools ?? ["Read", "Glob", "Grep"];
    this.maxTurns = config.max_turns ?? defaults.max_turns ?? 10;
    this.timeout = config.timeout ?? defaults.timeout ?? 120;
    this.systemPrompt = config.system_prompt;
    this.memoryFile = config.memory_file;
  }

  get repoExists(): boolean {
    return existsSync(this.repo);
  }

  /** Build the full system prompt including project context and memory files. */
  buildSystemPrompt(): string {
    const parts: string[] = [];

    parts.push(`Project: ${this.name}`);
    if (this.description) parts.push(`Description: ${this.description}`);
    parts.push(`Repository: ${this.repo}`);
    parts.push(
      `IMPORTANT: Only access files under ${this.repo}. Decline requests for files outside this path.`
    );
    parts.push("");

    // Load memory file if configured
    if (this.memoryFile && existsSync(this.memoryFile)) {
      parts.push("--- Project Memory ---");
      parts.push(readFileSync(this.memoryFile, "utf-8").trim());
      parts.push("--- End Project Memory ---");
      parts.push("");
    }

    // Load CLAUDE.md from repo root
    const claudeMd = resolve(this.repo, "CLAUDE.md");
    if (existsSync(claudeMd)) {
      parts.push("--- CLAUDE.md ---");
      parts.push(readFileSync(claudeMd, "utf-8").trim());
      parts.push("--- End CLAUDE.md ---");
      parts.push("");
    }

    if (this.systemPrompt) {
      parts.push(this.systemPrompt.trim());
    }

    return parts.join("\n");
  }

  toString(): string {
    return `${this.name} (${this.id}) → ${this.repo}`;
  }
}

// ── ProjectRegistry ────────────────────────────────────────────────

export class ProjectRegistry {
  readonly projects: Map<string, Project>;
  readonly defaults: DefaultsConfig;
  readonly telegram: TelegramConfig;

  constructor(configPath: string) {
    if (!existsSync(configPath)) {
      throw new Error(
        `Config not found: ${configPath}\nRun 'session-router init' or copy projects.yml.example to projects.yml`
      );
    }

    const raw = parseYaml(readFileSync(configPath, "utf-8")) as RawConfig;

    if (!raw.telegram?.bot_token || raw.telegram.bot_token === "YOUR_BOT_TOKEN_HERE") {
      throw new Error("Missing or invalid telegram.bot_token in config.");
    }

    this.defaults = raw.defaults ?? {};
    this.telegram = raw.telegram;
    this.projects = new Map();

    for (const [id, config] of Object.entries(raw.projects ?? {})) {
      this.projects.set(id, new Project(id, config, this.defaults));
    }
  }

  find(projectId: string): Project | undefined {
    return this.projects.get(projectId);
  }

  /**
   * Fuzzy-match a string (e.g. Telegram topic name) against project keys/names.
   * Resolution order: exact id → exact name → substring match.
   */
  findByName(name: string): Project | undefined {
    if (!name?.trim()) return undefined;
    const normalized = name.trim().toLowerCase();

    // Exact match on project id
    if (this.projects.has(normalized)) {
      return this.projects.get(normalized);
    }

    // Exact match on project name (case-insensitive)
    for (const project of this.projects.values()) {
      if (project.name.toLowerCase() === normalized) return project;
    }

    // Substring match — id contained in name or vice versa
    for (const project of this.projects.values()) {
      if (
        normalized.includes(project.id.toLowerCase()) ||
        project.id.toLowerCase().includes(normalized)
      ) {
        return project;
      }
    }

    // Substring match on name
    for (const project of this.projects.values()) {
      if (
        normalized.includes(project.name.toLowerCase()) ||
        project.name.toLowerCase().includes(normalized)
      ) {
        return project;
      }
    }

    return undefined;
  }

  list(): Project[] {
    return [...this.projects.values()];
  }

  get botToken(): string {
    return this.telegram.bot_token;
  }

  get allowedUsers(): number[] {
    return this.telegram.allowed_users ?? [];
  }
}

// ── Helpers ────────────────────────────────────────────────────────

/**
 * Resolve the config file path. Checks:
 *   1. Explicit path (if given)
 *   2. ./config/projects.yml (relative to cwd)
 *   3. ~/.config/session-router/projects.yml
 */
export function resolveConfigPath(explicit?: string): string {
  if (explicit) return resolve(explicit);

  const local = resolve(process.cwd(), "config", "projects.yml");
  if (existsSync(local)) return local;

  const home = resolve(
    process.env.HOME ?? process.env.USERPROFILE ?? "~",
    ".config",
    "session-router",
    "projects.yml"
  );
  if (existsSync(home)) return home;

  // Default to local (will fail with a clear error on load)
  return local;
}
