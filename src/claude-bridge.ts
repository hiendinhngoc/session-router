import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { Project } from "./config.js";

// ── Types ──────────────────────────────────────────────────────────

export interface ClaudeResult {
  text: string | null;
  sessionId: string | null;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number } | null;
  error: string | null;
  success: boolean;
}

interface ClaudeJsonOutput {
  result?: string;
  session_id?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  metadata?: { usage?: { input_tokens?: number; output_tokens?: number } };
  messages?: Array<{
    role: string;
    content: string | Array<{ type: string; text?: string }>;
  }>;
}

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  debug: (msg: string) => void;
};

// ── ClaudeBridge ───────────────────────────────────────────────────

/**
 * Bridges to Claude Code CLI using `claude -p` (non-interactive mode).
 * Each call spawns a process, optionally resuming a previous session.
 */
export class ClaudeBridge {
  private logger?: Logger;

  constructor(logger?: Logger) {
    this.logger = logger;
  }

  /**
   * Send a message to Claude Code and get a response.
   */
  async call(opts: {
    message: string;
    project?: Project;
    sessionId?: string | null;
  }): Promise<ClaudeResult> {
    const { message, project, sessionId } = opts;
    const args = this.buildArgs(message, project, sessionId);
    const cwd = project?.repoExists ? project.repo : process.cwd();
    const timeout = (project?.timeout ?? 120) * 1000;

    this.logger?.info(
      `[ClaudeBridge] Calling Claude CLI project=${project?.id ?? "none"} resume=${sessionId ? "yes" : "no"} cwd=${cwd}`
    );

    try {
      const { stdout, stderr } = await this.execute(args, cwd, timeout);
      return this.parseSuccess(stdout);
    } catch (e) {
      const err = e as ExecError;

      // execFile error with stderr/stdout (non-zero exit)
      if (err.stdout || err.stderr) {
        return this.parseError(err.stdout, err.stderr, err.code);
      }

      // Timeout
      if (err.killed || err.signal === "SIGTERM") {
        this.logger?.error(`[ClaudeBridge] Timed out after ${timeout}ms`);
        return {
          text: null,
          sessionId: sessionId ?? null,
          usage: null,
          error: "Claude timed out. Try a simpler question or /reset the session.",
          success: false,
        };
      }

      this.logger?.error(`[ClaudeBridge] Error: ${err.message}`);
      return {
        text: null,
        sessionId: sessionId ?? null,
        usage: null,
        error: `Error calling Claude: ${err.message}`,
        success: false,
      };
    }
  }

  // ── Private ────────────────────────────────────────────────────

  private buildArgs(
    message: string,
    project?: Project,
    sessionId?: string | null
  ): string[] {
    const args = ["-p", message, "--output-format", "json"];

    if (sessionId) {
      args.push("--resume", sessionId);
    }

    if (project) {
      if (project.tools.length > 0) {
        args.push("--allowedTools", project.tools.join(","));
      }
      args.push("--max-turns", String(project.maxTurns));

      const prompt = project.buildSystemPrompt();
      if (prompt.trim()) {
        args.push("--append-system-prompt", prompt);
      }
    }

    return args;
  }

  private execute(
    args: string[],
    cwd: string,
    timeout: number
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      execFile("claude", args, { cwd, timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          (err as ExecError).stdout = stdout;
          (err as ExecError).stderr = stderr;
          reject(err);
        } else {
          resolve({ stdout, stderr });
        }
      });
    });
  }

  private parseSuccess(stdout: string): ClaudeResult {
    const trimmed = stdout.trim();
    if (!trimmed) {
      return { text: "", sessionId: null, usage: null, error: null, success: true };
    }

    try {
      const data = JSON.parse(trimmed) as ClaudeJsonOutput;
      return {
        text: this.extractText(data),
        sessionId: data.session_id ?? null,
        usage: this.extractUsage(data),
        error: null,
        success: true,
      };
    } catch {
      // JSON parsing failed — return raw text
      return { text: trimmed, sessionId: null, usage: null, error: null, success: true };
    }
  }

  private parseError(
    stdout?: string,
    stderr?: string,
    code?: number | string | null
  ): ClaudeResult {
    let errorMsg = stderr?.trim() || stdout?.trim() || `Claude exited with code ${code}`;
    this.logger?.error(`[ClaudeBridge] Failed: ${errorMsg}`);

    return {
      text: null,
      sessionId: null,
      usage: null,
      error: errorMsg,
      success: false,
    };
  }

  private extractText(data: ClaudeJsonOutput): string {
    // Primary: "result" field
    if (data.result) return data.result;

    // Fallback: last assistant message
    if (data.messages) {
      const assistantMsgs = data.messages.filter((m) => m.role === "assistant");
      const last = assistantMsgs.at(-1);
      if (!last) return "";

      if (typeof last.content === "string") return last.content;
      if (Array.isArray(last.content)) {
        return last.content
          .filter((b) => b.type === "text" && b.text)
          .map((b) => b.text!)
          .join("\n");
      }
    }

    return JSON.stringify(data);
  }

  private extractUsage(
    data: ClaudeJsonOutput
  ): ClaudeResult["usage"] {
    const usage = data.usage ?? data.metadata?.usage;
    if (!usage) return null;

    const input = usage.input_tokens ?? 0;
    const output = usage.output_tokens ?? 0;
    return { inputTokens: input, outputTokens: output, totalTokens: input + output };
  }
}

// ── Internal types ─────────────────────────────────────────────────

interface ExecError extends Error {
  code?: number | string | null;
  killed?: boolean;
  signal?: string;
  stdout?: string;
  stderr?: string;
}
