#!/usr/bin/env node

import { resolve } from "node:path";
import { ProjectRegistry, resolveConfigPath } from "./config.js";
import { SessionStore } from "./session-store.js";
import { ClaudeBridge } from "./claude-bridge.js";
import { Router } from "./router.js";
import { TelegramBot } from "./bot.js";
import { runInit } from "./init.js";

const VERSION = "0.1.0";

// ── CLI ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case "init":
      await runInit();
      return;

    case "start":
    case undefined:
      await start(args.slice(command === "start" ? 1 : 0));
      return;

    case "version":
    case "--version":
    case "-v":
      console.log(`session-router v${VERSION}`);
      return;

    case "help":
    case "--help":
    case "-h":
      printHelp();
      return;

    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

function printHelp(): void {
  console.log(`
session-router v${VERSION}
Project-aware routing layer for Claude Code via Telegram.

Usage:
  session-router init          Interactive setup wizard
  session-router start         Start the bot (default)
  session-router help          Show this help

Options:
  --config <path>     Path to projects.yml
  --state-dir <path>  Path to state directory
  --debug             Enable debug logging
  --quiet             Only show warnings and errors

Setup:
  1. npx session-router init
  2. Create a Telegram Forum group, add your bot as admin
  3. Create topics named after your projects
  4. npx session-router start
  `.trim());
}

// ── Boot ───────────────────────────────────────────────────────────

async function start(args: string[]): Promise<void> {
  // Parse options
  let configPath: string | undefined;
  let stateDir: string | undefined;
  let logLevel: "debug" | "info" | "warn" = "info";

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--config":
      case "-c":
        configPath = args[++i];
        if (!configPath) {
          console.error("Error: --config requires a path");
          process.exit(1);
        }
        break;
      case "--state-dir":
        stateDir = args[++i];
        if (!stateDir) {
          console.error("Error: --state-dir requires a path");
          process.exit(1);
        }
        break;
      case "--debug":
        logLevel = "debug";
        break;
      case "--quiet":
        logLevel = "warn";
        break;
    }
  }

  // Logger
  const logger = createLogger(logLevel);

  logger.info(`[Boot] Session Router v${VERSION}`);

  // Resolve config
  const resolvedConfig = resolveConfigPath(configPath);
  logger.info(`[Boot] Config: ${resolvedConfig}`);

  // Load config
  const registry = new ProjectRegistry(resolvedConfig);
  logger.info(
    `[Boot] Loaded ${registry.projects.size} project(s): ${[...registry.projects.keys()].join(", ")}`
  );

  // Validate projects
  for (const project of registry.projects.values()) {
    if (project.repoExists) {
      logger.info(`[Boot]   ✅ ${project.name} → ${project.repo}`);
    } else {
      logger.warn(`[Boot]   ⚠️  ${project.name} → ${project.repo} (not found)`);
    }
  }

  // State directory
  const resolvedStateDir =
    stateDir ?? resolve(resolvedConfig, "..", "..", "state");
  logger.info(`[Boot] State: ${resolvedStateDir}`);

  // Initialize components
  const store = new SessionStore(resolvedStateDir);
  const bridge = new ClaudeBridge(logger);
  const router = new Router(registry, store, bridge, logger);

  // Expire idle sessions on boot
  const expired = store.expireIdleSessions();
  if (expired.length > 0) {
    logger.info(`[Boot] Expired ${expired.length} idle session(s)`);
  }

  // Start bot
  const bot = new TelegramBot({
    token: registry.botToken,
    router,
    allowedUsers: registry.allowedUsers,
    logger,
  });

  await bot.start();
}

// ── Logger ─────────────────────────────────────────────────────────

function createLogger(level: "debug" | "info" | "warn") {
  const levels = { debug: 0, info: 1, warn: 2, error: 3 };
  const minLevel = levels[level];

  const log = (lvl: keyof typeof levels, msg: string) => {
    if (levels[lvl] < minLevel) return;
    const ts = new Date().toISOString().replace("T", " ").slice(0, 19);
    const prefix = lvl.toUpperCase().padEnd(5);
    console.log(`[${ts}] ${prefix} ${msg}`);
  };

  return {
    debug: (msg: string) => log("debug", msg),
    info: (msg: string) => log("info", msg),
    warn: (msg: string) => log("warn", msg),
    error: (msg: string) => log("error", msg),
  };
}

// ── Run ────────────────────────────────────────────────────────────

main().catch((e) => {
  console.error(`Fatal: ${(e as Error).message}`);
  process.exit(1);
});
