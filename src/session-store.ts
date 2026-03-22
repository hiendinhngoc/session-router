import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// ── Types ──────────────────────────────────────────────────────────

export interface SessionEntry {
  project_id: string;
  session_id: string | null;
  bound_by: "auto" | "manual";
  last_active: string;
  message_count: number;
}

type StateData = Record<string, SessionEntry>;

// ── SessionStore ───────────────────────────────────────────────────

/**
 * Persists session state (topic → project binding + Claude session IDs)
 * to a JSON file.
 *
 * State maps topic IDs to their project binding and Claude session.
 */
export class SessionStore {
  private data: StateData;
  private readonly stateFile: string;

  constructor(stateDir: string) {
    mkdirSync(stateDir, { recursive: true });
    this.stateFile = join(stateDir, "sessions.json");
    this.data = this.load();
  }

  /** Get session data for a topic. */
  get(topicId: number | string): SessionEntry | undefined {
    return this.data[String(topicId)];
  }

  /** Bind a topic to a project. */
  bind(
    topicId: number | string,
    projectId: string,
    opts: { sessionId?: string; boundBy?: "auto" | "manual" } = {}
  ): void {
    const key = String(topicId);
    const existing = this.data[key];

    this.data[key] = {
      project_id: projectId,
      session_id: opts.sessionId ?? existing?.session_id ?? null,
      bound_by: opts.boundBy ?? "auto",
      last_active: new Date().toISOString(),
      message_count: existing?.message_count ?? 0,
    };

    this.save();
  }

  /** Update the Claude session ID for a topic (after first Claude call). */
  updateSessionId(topicId: number | string, sessionId: string): void {
    const entry = this.data[String(topicId)];
    if (!entry) return;

    entry.session_id = sessionId;
    entry.last_active = new Date().toISOString();
    this.save();
  }

  /** Record that a message was processed. */
  touch(topicId: number | string): void {
    const entry = this.data[String(topicId)];
    if (!entry) return;

    entry.last_active = new Date().toISOString();
    entry.message_count = (entry.message_count ?? 0) + 1;
    this.save();
  }

  /** Clear the Claude session (keeps binding). */
  resetSession(topicId: number | string): void {
    const entry = this.data[String(topicId)];
    if (!entry) return;

    entry.session_id = null;
    entry.message_count = 0;
    this.save();
  }

  /** Remove all state for a topic. */
  unbind(topicId: number | string): void {
    delete this.data[String(topicId)];
    this.save();
  }

  /** Get project_id for a topic, if bound. */
  projectIdFor(topicId: number | string): string | undefined {
    return this.data[String(topicId)]?.project_id;
  }

  /** Get Claude session_id for a topic, if any. */
  sessionIdFor(topicId: number | string): string | null | undefined {
    return this.data[String(topicId)]?.session_id;
  }

  /** Check if a topic's session has been idle longer than timeout. */
  isIdle(topicId: number | string, timeoutMs: number = 7200_000): boolean {
    const entry = this.data[String(topicId)];
    if (!entry?.last_active) return true;

    const lastActive = new Date(entry.last_active).getTime();
    return Date.now() - lastActive > timeoutMs;
  }

  /** Expire idle sessions (clear session_id but keep binding). */
  expireIdleSessions(timeoutMs: number = 7200_000): string[] {
    const expired: string[] = [];

    for (const [topicId, entry] of Object.entries(this.data)) {
      if (!entry.session_id || !entry.last_active) continue;

      const lastActive = new Date(entry.last_active).getTime();
      if (Date.now() - lastActive > timeoutMs) {
        entry.session_id = null;
        expired.push(topicId);
      }
    }

    if (expired.length > 0) this.save();
    return expired;
  }

  /** List all entries. */
  all(): Readonly<StateData> {
    return { ...this.data };
  }

  // ── Private ────────────────────────────────────────────────────

  private load(): StateData {
    if (!existsSync(this.stateFile)) return {};

    try {
      const raw = readFileSync(this.stateFile, "utf-8");
      return JSON.parse(raw) as StateData;
    } catch (e) {
      console.warn(
        `[SessionStore] Corrupt state file, starting fresh: ${(e as Error).message}`
      );
      return {};
    }
  }

  private save(): void {
    try {
      writeFileSync(this.stateFile, JSON.stringify(this.data, null, 2), "utf-8");
    } catch (e) {
      console.error(`[SessionStore] Failed to save state: ${(e as Error).message}`);
    }
  }
}
