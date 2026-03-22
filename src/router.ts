import type { Project, ProjectRegistry } from "./config.js";
import type { SessionStore } from "./session-store.js";
import type { ClaudeBridge } from "./claude-bridge.js";

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

// ── Router ─────────────────────────────────────────────────────────

/**
 * Routes incoming Telegram messages to the correct project and Claude session.
 *
 * Resolution order:
 *   1. Existing manual binding in session store
 *   2. Existing auto binding in session store
 *   3. Fuzzy match topic name against project registry
 *   4. Unbound (no project context)
 */
export class Router {
  constructor(
    private registry: ProjectRegistry,
    private store: SessionStore,
    private bridge: ClaudeBridge,
    private logger?: Logger
  ) {}

  /**
   * Process a message and return a response string.
   */
  async handleMessage(opts: {
    text: string;
    topicId?: number;
    topicName?: string;
    userId: number;
  }): Promise<string> {
    const { text, topicId, topicName, userId } = opts;

    // Handle commands
    if (text.startsWith("/")) {
      return this.handleCommand(text, topicId, topicName);
    }

    // Resolve project
    const project = this.resolveProject(topicId, topicName);

    // Get existing session ID (if not expired)
    let sessionId: string | null = null;
    if (topicId != null) {
      if (this.store.isIdle(topicId)) {
        this.logger?.info(`[Router] Session expired for topic ${topicId}, starting fresh`);
        this.store.resetSession(topicId);
      } else {
        sessionId = this.store.sessionIdFor(topicId) ?? null;
      }
    }

    this.logger?.info(
      `[Router] Routing topic=${topicId} project=${project?.id ?? "unbound"} resume=${sessionId ? "yes" : "no"}`
    );

    // Call Claude
    const result = await this.bridge.call({
      message: text,
      project: project ?? undefined,
      sessionId,
    });

    // Update state
    if (result.success && topicId != null) {
      if (result.sessionId && result.sessionId !== sessionId) {
        this.store.updateSessionId(topicId, result.sessionId);
      }
      this.store.touch(topicId);
    }

    if (result.success) {
      return this.formatResponse(result.text ?? "", project);
    }
    return `⚠️ ${result.error}`;
  }

  // ── Project resolution ─────────────────────────────────────────

  private resolveProject(
    topicId?: number,
    topicName?: string
  ): Project | undefined {
    if (topicId != null) {
      // Check existing binding
      const boundProjectId = this.store.projectIdFor(topicId);
      if (boundProjectId) {
        const project = this.registry.find(boundProjectId);
        if (project) return project;
        this.logger?.warn(
          `[Router] Bound project '${boundProjectId}' not found in config`
        );
      }

      // Try auto-bind from topic name
      if (topicName) {
        const project = this.registry.findByName(topicName);
        if (project) {
          this.store.bind(topicId, project.id, { boundBy: "auto" });
          this.logger?.info(
            `[Router] Auto-bound topic '${topicName}' → project '${project.id}'`
          );
          return project;
        }
      }
    }

    return undefined;
  }

  // ── Commands ───────────────────────────────────────────────────

  private handleCommand(
    text: string,
    topicId?: number,
    topicName?: string
  ): string {
    const [command, ...rest] = text.trim().split(/\s+/);
    const args = rest.join(" ");

    switch (command!.toLowerCase()) {
      case "/projects":
      case "/list":
        return this.cmdProjects();
      case "/bind":
        return this.cmdBind(args, topicId);
      case "/unbind":
        return this.cmdUnbind(topicId);
      case "/reset":
        return this.cmdReset(topicId);
      case "/status":
        return this.cmdStatus(topicId);
      case "/help":
      case "/start":
        return this.cmdHelp();
      default:
        return `Unknown command: ${command}. Try /help`;
    }
  }

  private cmdProjects(): string {
    const projects = this.registry.list();
    if (projects.length === 0) return "No projects configured.";

    const lines = ["📂 *Configured Projects:*", ""];
    for (const p of projects) {
      const status = p.repoExists ? "✅" : "❌";
      lines.push(`${status} *${p.name}* (\`${p.id}\`)`);
      if (p.description) lines.push(`    ${p.description}`);
    }
    return lines.join("\n");
  }

  private cmdBind(args: string, topicId?: number): string {
    if (!args?.trim()) {
      return "Usage: `/bind <project_id>`\nSee /projects for available IDs.";
    }
    if (topicId == null) {
      return "This command only works in Forum topics.";
    }

    const projectId = args.trim().toLowerCase();
    const project =
      this.registry.find(projectId) ?? this.registry.findByName(projectId);

    if (!project) {
      return `Project not found: \`${projectId}\`\nSee /projects for available IDs.`;
    }

    this.store.bind(topicId, project.id, { boundBy: "manual" });
    this.store.resetSession(topicId);

    return `✅ Bound this topic to *${project.name}* (\`${project.id}\`)\nRepo: \`${project.repo}\``;
  }

  private cmdUnbind(topicId?: number): string {
    if (topicId == null) return "This command only works in Forum topics.";
    this.store.unbind(topicId);
    return "✅ Unbound this topic. Messages will run without project context.";
  }

  private cmdReset(topicId?: number): string {
    if (topicId == null) return "This command only works in Forum topics.";
    this.store.resetSession(topicId);
    return "✅ Session reset. Next message will start a fresh conversation.";
  }

  private cmdStatus(topicId?: number): string {
    if (topicId == null) {
      return "Send this in a Forum topic to see its status.";
    }

    const entry = this.store.get(topicId);
    if (!entry) {
      return "📋 *Status:* Unbound topic (no project assigned)\nUse `/bind <project>` to assign one.";
    }

    const project = this.registry.find(entry.project_id);
    const lines = [
      "📋 *Status:*",
      `Project: *${project?.name ?? entry.project_id}* (\`${entry.project_id}\`)`,
      `Bound by: ${entry.bound_by}`,
      `Session: \`${entry.session_id ?? "none (will start fresh)"}\``,
      `Messages: ${entry.message_count ?? 0}`,
      `Last active: ${entry.last_active ?? "never"}`,
    ];
    return lines.join("\n");
  }

  private cmdHelp(): string {
    return [
      "🤖 *Session Router — Help*",
      "",
      "Send any message in a Forum topic to chat with Claude in that project's context.",
      "",
      "*Commands:*",
      "`/projects` — List configured projects",
      "`/bind <project>` — Bind this topic to a project",
      "`/unbind` — Remove project binding",
      "`/reset` — Clear conversation, start fresh",
      "`/status` — Show current topic info",
      "`/help` — Show this message",
      "",
      "*How it works:*",
      "Topics auto-bind to projects by name matching.",
      "Or use `/bind` to set manually.",
      'The "General" topic works without a project (unbound mode).',
    ].join("\n");
  }

  // ── Formatting ─────────────────────────────────────────────────

  private formatResponse(text: string, project?: Project | null): string {
    if (!project || !text) return text;
    return `[${project.name}] ${text}`;
  }
}
