# Architecture

## Overview

Session Router is a project-aware routing layer between Telegram and Claude Code.
It maps Telegram Forum topics to code projects, giving each project isolated
context, memory, and tool access.

```
Telegram Forum Group
  ├── Topic: "my-webapp"    → Claude Code in /repos/my-webapp
  ├── Topic: "api-server"   → Claude Code in /repos/api-server
  ├── Topic: "ai-tools"     → Claude Code in /repos/ai-tools
  └── Topic: "General"      → Claude Code (no project context)
                ↓
┌─────────────────────────────────────────────────┐
│  session-router                                 │
│                                                 │
│  ┌──────────┐   ┌────────┐   ┌──────────────┐  │
│  │ Telegram  │──→│ Router │──→│ Claude Bridge │  │
│  │   Bot     │   │        │   │              │  │
│  │ (grammY)  │   │        │   │ claude -p    │  │
│  └──────────┘   └───┬────┘   └──────────────┘  │
│                     │                           │
│         ┌───────────┼───────────┐               │
│         │           │           │               │
│  ┌──────┴───┐ ┌─────┴────┐ ┌───┴──────────┐    │
│  │ Project  │ │ Session  │ │ Config       │    │
│  │ Registry │ │ Store    │ │ (YAML)       │    │
│  └──────────┘ └──────────┘ └──────────────┘    │
└─────────────────────────────────────────────────┘
                ↓
Claude Code CLI (per-project working directory)
```

## Message Flow

```
1. User sends message in Telegram Forum topic
        ↓
2. Bot receives message, extracts topic_id + topic_name
        ↓
3. Bot checks user allowlist (security)
        ↓
4. Bot sends "typing..." indicator
        ↓
5. Router resolves project:
   a. Check session store for existing binding
   b. Fuzzy-match topic name against project config
   c. Fall back to unbound mode
        ↓
6. Router checks for idle session expiry
        ↓
7. Claude Bridge builds CLI command:
   claude -p "message" \
     --resume SESSION_ID \
     --output-format json \
     --allowedTools "Read,Edit,Bash" \
     --max-turns 15 \
     --append-system-prompt "..."
        ↓
8. Claude Bridge spawns process in project's repo directory
        ↓
9. Claude processes the request (reading files, writing code, etc.)
        ↓
10. Claude Bridge parses JSON output:
    - result text
    - session_id (for resumption)
    - usage stats (tokens)
        ↓
11. Router updates session store with new session_id
        ↓
12. Bot formats response with project prefix: [My Webapp] ...
        ↓
13. Bot splits long messages and sends to Telegram
```

## Component Details

### Telegram Bot (`bot.ts`)

The bot layer handles all Telegram-specific concerns using the grammY framework.

Responsibilities:
- Long-polling for messages (no webhook needed)
- User allowlist enforcement
- Forum topic identification via `message_thread_id`
- Typing indicators during Claude processing
- Message splitting for Telegram's 4096 character limit
- Markdown rendering with fallback to plain text

### Router (`router.ts`)

The routing layer maps messages to projects and manages the command interface.

Project resolution order:
1. Existing manual binding in session store (`/bind`)
2. Existing auto binding in session store
3. Fuzzy match topic name against project config
4. Unbound mode (no project context)

Commands: `/projects`, `/bind`, `/unbind`, `/reset`, `/status`, `/help`

### Claude Bridge (`claude-bridge.ts`)

Interfaces with Claude Code CLI in non-interactive mode (`-p` flag).

Key design choice: We use `claude -p` instead of the Claude Agent SDK or tmux
because it provides a clean programmatic interface with structured JSON output
and session resumption (`--resume`), with no long-running processes to manage.

Each message spawns a new process, but `--resume SESSION_ID` maintains
conversation continuity. This is simpler and more reliable than managing
persistent processes.

### Project Registry (`config.ts`)

Loads project definitions from YAML config. Each project defines:
- `repo` — filesystem path to the codebase
- `tools` — which Claude tools are allowed (Read, Edit, Bash, etc.)
- `max_turns` — maximum agent turns per message
- `system_prompt` — project-specific instructions
- `memory_file` — path to a memory/context file

The registry also loads CLAUDE.md from each project's repo root automatically.

### Session Store (`session-store.ts`)

JSON-backed state persistence mapping topic IDs to:
- `project_id` — which project is bound
- `session_id` — Claude's session ID for resumption
- `bound_by` — "auto" (name match) or "manual" (`/bind`)
- `last_active` — for idle session expiry
- `message_count` — usage tracking

## Key Design Decisions

### 1. Forum Topics as UX Model

Each Telegram Forum topic maps to a project. This provides natural visual
separation without requiring slash commands to switch context. The "General"
topic works without a project binding for quick questions.

### 2. Claude CLI over SDK or tmux

We shell out to `claude -p` rather than using the Agent SDK (TypeScript/Python)
or managing tmux sessions (like ccbot). Reasons:
- Clean JSON output, no terminal parsing
- Session resumption via `--resume`
- No long-running processes to manage
- Language-agnostic (works from any runtime)

Trade-off: No streaming. Each message waits for the full response. Streaming
support would require the Agent SDK (future Phase 4).

### 3. Config-Driven Projects

Projects are defined in YAML, not hardcoded. Adding a new project is one config
change, no code modification needed. The config also supports per-project tool
restrictions and system prompts.

### 4. Mutable Bindings

Topic → project bindings are mutable, not permanent. Topics auto-bind by name,
but users can override with `/bind` and clear with `/unbind`. Sessions can be
reset without losing the binding.

### 5. Idle Expiry

Sessions expire after 2 hours of inactivity. This prevents stale context from
accumulating and ensures fresh starts when returning to a project after a break.
The binding persists; only the Claude session is cleared.

## Security Model

- **User allowlist**: Only configured Telegram user IDs can interact
- **Path restriction**: System prompt instructs Claude to stay within project directory
- **Tool restriction**: `--allowedTools` limits which Claude tools each project can use
- **No shared state**: Each project has its own session, memory, and context

## Future Phases

### Phase 2: Stronger Isolation
- Per-project CLAUDE.md enforcement
- Path validation in system prompts
- Permission mode configuration

### Phase 3: UX Polish
- Rich response formatting
- Token usage tracking per project
- Session statistics

### Phase 4: Advanced
- Streaming responses (Agent SDK sidecar)
- Docker sandbox per project
- Multi-agent routing
- Team/multi-user support
