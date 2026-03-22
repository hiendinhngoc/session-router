import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { writeFileSync, existsSync, mkdirSync, copyFileSync } from "node:fs";
import { resolve, dirname } from "node:path";

/**
 * Interactive setup wizard. Guides the user through creating a projects.yml config.
 *
 * Usage: npx session-router init
 */
export async function runInit(): Promise<void> {
  const rl = createInterface({ input: stdin, output: stdout });

  console.log("");
  console.log("🤖 Session Router — Setup");
  console.log("─".repeat(40));
  console.log("");

  try {
    // 1. Bot token
    console.log("Step 1: Telegram Bot Token");
    console.log("Create a bot at https://t.me/BotFather and paste the token.");
    console.log("");
    const token = await rl.question("Bot token: ");
    if (!token.trim()) {
      console.error("❌ Bot token is required.");
      process.exit(1);
    }
    console.log("");

    // 2. User ID
    console.log("Step 2: Your Telegram User ID");
    console.log("Send /start to @userinfobot on Telegram to find your ID.");
    console.log("");
    const userIdStr = await rl.question("Your user ID: ");
    const userId = parseInt(userIdStr.trim(), 10);
    if (isNaN(userId)) {
      console.error("❌ Invalid user ID. Must be a number.");
      process.exit(1);
    }
    console.log("");

    // 3. Projects
    console.log("Step 3: Add Projects");
    console.log("For each project, provide an ID (lowercase, hyphens ok) and the repo path.");
    console.log('Type "done" when finished.');
    console.log("");

    interface ProjectEntry {
      id: string;
      name: string;
      repo: string;
      description: string;
    }

    const projects: ProjectEntry[] = [];
    while (true) {
      const id = await rl.question(`Project ID (or "done"): `);
      if (id.trim().toLowerCase() === "done") break;
      if (!id.trim()) continue;

      const name = await rl.question(`  Display name [${id}]: `);
      const repo = await rl.question("  Repo path: ");
      const desc = await rl.question("  Description (optional): ");

      if (!repo.trim()) {
        console.log("  ⚠️  Skipped — repo path is required.");
        continue;
      }

      projects.push({
        id: id.trim().toLowerCase().replace(/\s+/g, "-"),
        name: name.trim() || id.trim(),
        repo: repo.trim(),
        description: desc.trim(),
      });
      console.log(`  ✅ Added ${id.trim()}`);
      console.log("");
    }
    console.log("");

    // 4. Config location
    console.log("Step 4: Config Location");
    const defaultPath = resolve(process.cwd(), "config", "projects.yml");
    const homePath = resolve(
      process.env.HOME ?? "~",
      ".config",
      "session-router",
      "projects.yml"
    );

    console.log(`  1. ${defaultPath} (project-local)`);
    console.log(`  2. ${homePath} (global)`);
    console.log("");
    const locChoice = await rl.question("Choose location [1]: ");
    const configPath = locChoice.trim() === "2" ? homePath : defaultPath;

    // Generate YAML
    const yaml = generateYaml(token.trim(), userId, projects);

    // Write
    mkdirSync(dirname(configPath), { recursive: true });

    if (existsSync(configPath)) {
      const overwrite = await rl.question(
        `⚠️  ${configPath} already exists. Overwrite? [y/N]: `
      );
      if (overwrite.trim().toLowerCase() !== "y") {
        console.log("Aborted.");
        process.exit(0);
      }
    }

    writeFileSync(configPath, yaml, "utf-8");
    console.log("");
    console.log(`✅ Config written to ${configPath}`);
    console.log("");

    // Create state dir
    const stateDir = resolve(dirname(configPath), "..", "state");
    mkdirSync(stateDir, { recursive: true });

    console.log("─".repeat(40));
    console.log("Next steps:");
    console.log("  1. Create a Telegram Forum group (enable Topics)");
    console.log("  2. Add your bot to the group as admin");
    console.log('  3. Create topics named after your projects (e.g. "my-webapp")');
    console.log("  4. Run: npx session-router start");
    console.log("");
  } finally {
    rl.close();
  }
}

function generateYaml(
  token: string,
  userId: number,
  projects: Array<{ id: string; name: string; repo: string; description: string }>
): string {
  const lines: string[] = [
    "# Session Router — Configuration",
    `# Generated on ${new Date().toISOString().split("T")[0]}`,
    "",
    "telegram:",
    `  bot_token: "${token}"`,
    "  allowed_users:",
    `    - ${userId}`,
    "",
    "defaults:",
    "  tools:",
    "    - Read",
    "    - Glob",
    "    - Grep",
    "  max_turns: 10",
    "  timeout: 120",
    "",
    "projects:",
  ];

  if (projects.length === 0) {
    lines.push("  # Add projects here. Example:");
    lines.push("  # my-project:");
    lines.push('  #   name: "My Project"');
    lines.push('  #   repo: "/path/to/repo"');
    lines.push('  #   description: "Project description"');
  } else {
    for (const p of projects) {
      lines.push(`  ${p.id}:`);
      lines.push(`    name: "${p.name}"`);
      lines.push(`    repo: "${p.repo}"`);
      if (p.description) {
        lines.push(`    description: "${p.description}"`);
      }
      lines.push("    tools:");
      lines.push("      - Read");
      lines.push("      - Edit");
      lines.push("      - Bash");
      lines.push("      - Glob");
      lines.push("      - Grep");
      lines.push("    max_turns: 15");
      lines.push("");
    }
  }

  return lines.join("\n") + "\n";
}
