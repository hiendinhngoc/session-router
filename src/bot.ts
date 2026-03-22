import { Bot as GrammyBot, Context } from "grammy";
import type { Router } from "./router.js";

const TELEGRAM_MAX_LENGTH = 4096;

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  debug: (msg: string) => void;
};

// ── TelegramBot ────────────────────────────────────────────────────

/**
 * Telegram bot that listens for messages in a Forum Supergroup
 * and routes them through the Router.
 *
 * Supports:
 *   - Forum topics (message_thread_id)
 *   - User allowlist
 *   - Long message splitting (4096 char limit)
 *   - "Typing" indicator while Claude processes
 */
export class TelegramBot {
  private bot: GrammyBot;
  private router: Router;
  private allowedUsers: Set<number>;
  private logger?: Logger;

  constructor(opts: {
    token: string;
    router: Router;
    allowedUsers?: number[];
    logger?: Logger;
  }) {
    this.bot = new GrammyBot(opts.token);
    this.router = opts.router;
    this.allowedUsers = new Set(opts.allowedUsers ?? []);
    this.logger = opts.logger;

    this.setupHandlers();
  }

  async start(): Promise<void> {
    this.logger?.info("[Bot] Starting Telegram bot...");

    if (this.allowedUsers.size > 0) {
      this.logger?.info(
        `[Bot] Allowed users: ${[...this.allowedUsers].join(", ")}`
      );
    }

    // Graceful shutdown
    const stop = () => {
      this.logger?.info("[Bot] Shutting down...");
      this.bot.stop();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    this.logger?.info("[Bot] Connected. Listening for messages...");
    await this.bot.start();
  }

  // ── Setup ──────────────────────────────────────────────────────

  private setupHandlers(): void {
    // Middleware: user allowlist
    this.bot.use(async (ctx, next) => {
      const userId = ctx.from?.id;
      if (!userId) return;

      if (this.allowedUsers.size > 0 && !this.allowedUsers.has(userId)) {
        this.logger?.warn(`[Bot] Unauthorized user ${userId}`);
        return;
      }

      await next();
    });

    // Handle text messages
    this.bot.on("message:text", async (ctx) => {
      await this.handleMessage(ctx);
    });

    // Error handler
    this.bot.catch((err) => {
      this.logger?.error(`[Bot] Error: ${err.message}`);
    });
  }

  // ── Message handling ───────────────────────────────────────────

  private async handleMessage(ctx: Context): Promise<void> {
    const text = ctx.message?.text;
    if (!text?.trim()) return;

    const userId = ctx.from!.id;
    const chatId = ctx.chat!.id;
    const topicId = ctx.message?.message_thread_id;
    const topicName = this.extractTopicName(ctx);

    this.logger?.info(
      `[Bot] Message from user=${userId} topic=${topicId ?? "none"} name=${topicName ?? "unknown"}`
    );

    // Start typing indicator
    const typingInterval = setInterval(async () => {
      try {
        await ctx.api.sendChatAction(chatId, "typing", {
          message_thread_id: topicId,
        });
      } catch {
        // Ignore typing errors
      }
    }, 4000);

    // Send initial typing
    try {
      await ctx.api.sendChatAction(chatId, "typing", {
        message_thread_id: topicId,
      });
    } catch {
      // Ignore
    }

    try {
      // Route message
      const response = await this.router.handleMessage({
        text,
        topicId,
        topicName: topicName ?? undefined,
        userId,
      });

      // Stop typing
      clearInterval(typingInterval);

      // Send response
      await this.sendResponse(ctx, response, topicId);
    } catch (e) {
      clearInterval(typingInterval);
      this.logger?.error(`[Bot] Handler error: ${(e as Error).message}`);
      await this.sendResponse(
        ctx,
        `⚠️ Internal error: ${(e as Error).message}`,
        topicId
      );
    }
  }

  /**
   * Extract topic name from the message context.
   * Telegram only includes this in forum_topic_created service messages.
   */
  private extractTopicName(ctx: Context): string | null {
    const reply = ctx.message?.reply_to_message;
    if (reply && "forum_topic_created" in reply && reply.forum_topic_created) {
      return reply.forum_topic_created.name;
    }
    return null;
  }

  // ── Response sending ───────────────────────────────────────────

  private async sendResponse(
    ctx: Context,
    text: string,
    topicId?: number
  ): Promise<void> {
    if (!text?.trim()) return;

    const chunks = splitMessage(text);

    for (const chunk of chunks) {
      try {
        await ctx.api.sendMessage(ctx.chat!.id, chunk, {
          message_thread_id: topicId,
          parse_mode: "Markdown",
          // @ts-ignore — grammy supports this but type may lag
          disable_web_page_preview: true,
        });
      } catch (e) {
        // If Markdown parsing fails, retry without it
        if ((e as Error).message?.includes("can't parse")) {
          await ctx.api.sendMessage(ctx.chat!.id, chunk, {
            message_thread_id: topicId,
          });
        } else {
          this.logger?.error(`[Bot] Send error: ${(e as Error).message}`);
          throw e;
        }
      }
    }
  }
}

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Split a message into chunks that fit Telegram's 4096 char limit.
 * Tries to split at newlines, then spaces, then hard-cuts.
 */
function splitMessage(text: string): string[] {
  if (text.length <= TELEGRAM_MAX_LENGTH) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > TELEGRAM_MAX_LENGTH) {
    // Try newline near the limit
    let splitAt = remaining.lastIndexOf("\n", TELEGRAM_MAX_LENGTH);

    // Try space if no good newline
    if (splitAt < 0 || splitAt < TELEGRAM_MAX_LENGTH / 2) {
      splitAt = remaining.lastIndexOf(" ", TELEGRAM_MAX_LENGTH);
    }

    // Hard cut as last resort
    if (splitAt < 0 || splitAt < TELEGRAM_MAX_LENGTH / 2) {
      splitAt = TELEGRAM_MAX_LENGTH;
    }

    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}
