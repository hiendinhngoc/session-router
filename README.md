# session-router

Project-aware routing layer for Claude Code via Telegram. Each Forum topic maps to a project with isolated context, memory, and tools.

```
Telegram Forum Group
  ├── Topic: "my-webapp"    → Claude Code in /repos/my-webapp
  ├── Topic: "api-server"   → Claude Code in /repos/api-server
  └── Topic: "General"      → Claude Code (no project context)
```

## Quick Start

```bash
# Setup (interactive wizard)
npx session-router init

# Run
npx session-router start
```

That's it. The `init` wizard walks you through creating a bot, adding your user ID, and configuring projects.

## Prerequisites

- Node.js 18+
- Claude Code CLI installed and authenticated (`claude --version`)
- A Telegram bot token (from [@BotFather](https://t.me/BotFather))

## Setup

### 1. Create a Telegram Bot

1. Open [@BotFather](https://t.me/BotFather) on Telegram
2. Send `/newbot`, follow the prompts
3. Copy the bot token

### 2. Run the Setup Wizard

```bash
npx session-router init
```

This creates `config/projects.yml` with your bot token, user ID, and projects.

### 3. Create a Telegram Forum Group

1. Create a new Telegram group
2. Go to group settings → enable **Topics**
3. Add your bot to the group as **admin**
4. Create topics named after your project keys (e.g., "my-webapp", "api-server")

### 4. Start the Bot

```bash
npx session-router start
```

Options:

```
--config <path>     Custom config file path
--state-dir <path>  Custom state directory
--debug             Verbose logging
--quiet             Warnings only
```

## Commands

| Command              | Description                          |
|----------------------|--------------------------------------|
| `/projects`          | List configured projects             |
| `/bind <project>`    | Bind current topic to a project      |
| `/unbind`            | Remove project binding               |
| `/reset`             | Clear conversation, start fresh      |
| `/status`            | Show current topic info              |
| `/help`              | Show help                            |

## How It Works

1. You send a message in a Forum topic
2. Session Router matches the topic name to a configured project
3. Claude Code runs in that project's directory with its specific tools and context
4. The response comes back to the same topic

Topics auto-bind by name matching. Use `/bind <project>` to override. The "General" topic works without any project binding.

Sessions persist across messages via Claude's `--resume` flag. They expire after 2 hours of inactivity. Use `/reset` to start fresh.

## Configuration

```yaml
telegram:
  bot_token: "your-token"
  allowed_users:
    - 123456789

defaults:
  tools: [Read, Glob, Grep]
  max_turns: 10
  timeout: 120

projects:
  my-webapp:
    name: "My Webapp"
    repo: "/path/to/repos/my-webapp"
    description: "Next.js web application"
    tools: [Read, Edit, Bash, Glob, Grep]
    max_turns: 15
    system_prompt: |
      You are working on My Webapp, a Next.js web application.
```

See `config/projects.yml.example` for a full example.

## Architecture

See [docs/architecture.md](docs/architecture.md) for the full system design, message flow, and design decisions.

## Development

```bash
git clone https://github.com/hiendinhngoc/session-router.git
cd session-router
npm install
npm run build
npm start
```

## License

MIT
