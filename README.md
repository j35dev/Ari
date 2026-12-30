<div align="center">

<img src="brand/icon.svg" width="96" height="96" alt="Ari">

# Ari

**One calm desktop for every coding agent on your machine.**

Run Claude Code, Codex, OpenCode, Grok, Qoder, Pi, Hermes, Antigravity and more side by side,<br>
review what they change, and keep them going from your phone. Local-first, no account.

[![Release](https://img.shields.io/github/v/release/j35dev/Ari?include_prereleases&style=flat-square&label=release&color=6366f1)](https://github.com/j35dev/Ari/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/j35dev/Ari/total?style=flat-square&color=6366f1)](https://github.com/j35dev/Ari/releases)
[![Verify](https://img.shields.io/github/actions/workflow/status/j35dev/Ari/verify.yml?branch=main&style=flat-square&label=verify)](https://github.com/j35dev/Ari/actions/workflows/verify.yml)
[![License: MIT](https://img.shields.io/github/license/j35dev/Ari?style=flat-square&color=64748b)](./LICENSE)
[![Stars](https://img.shields.io/github/stars/j35dev/Ari?style=flat-square&color=eab308)](https://github.com/j35dev/Ari/stargazers)
<br>
[![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748b?style=flat-square)](#install)
[![Status: beta](https://img.shields.io/badge/status-beta-f97316?style=flat-square)](https://github.com/j35dev/Ari/issues)

[**Download**](https://github.com/j35dev/Ari/releases/latest) · [Features](#feature-tour) · [Mobile](#your-phone-as-a-remote) · [Build](#build-from-source) · [Contributing](#contributing)

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-light.webp">
  <img alt="Ari: a finished session that fixed a cart total, with the working-tree diff open in the side panel" src="docs/images/hero-dark.webp">
</picture>

<br>

Ari is an open-source **agent development environment** for Windows, macOS and Linux. It drives
the coding agents you already have installed and signed in, through their own protocols, and
gives them one place to work: a transcript you can actually read, a diff you can review, a
terminal, a browser, and a phone that stays in the loop. Its built-in harness, **Ari Core**,
turns any OpenAI-, Anthropic- or Ollama-compatible endpoint into an agent too.

> [!NOTE]
> Ari is in **beta**. Expect rough edges, and please [report them](https://github.com/j35dev/Ari/issues).

## Feature tour

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/feature-activity.webp" alt="An agent turn with its reads and searches grouped into an activity log above the answer">
      <p><b>Every step, readable.</b> Reads, searches, edits and commands fold into a quiet
      activity log. Open any row for the diff or the full output.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/feature-split.webp" alt="Two sessions open side by side">
      <p><b>Agents side by side.</b> Split the stage to run Claude and Codex in parallel, and
      keep separate spaces for separate work.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/feature-models.webp" alt="The model picker on the start page, with a tab for each installed provider and an effort slider">
      <p><b>Every model in one picker.</b> Provider, model, reasoning effort and permissions
      sit in the composer. Ari remembers the last model you used with each provider in the project.
      A new session can start in its own Git worktree.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/feature-browser.webp" alt="The in-app browser showing the page the agent just changed">
      <p><b>A browser beside the chat.</b> Open your app, pick an element to mention it, or let
      the agent navigate, click and screenshot through Ari's browser tools.</p>
    </td>
  </tr>
</table>

**And the rest of the workbench:**

- **Review and ship.** A Changes panel with split or unified diffs, then commit, push and open a
  pull request from the titlebar. Claude can write the commit message from the files you picked.
  Pull requests and issues are listed through the GitHub CLI.
- **Files and terminals.** A project file explorer with an editor. Open a terminal in the side
  panel or in any split pane before starting a chat, even with no project open. A project's menu
  opens its folder in VS Code, Cursor, Zed and other installed editors, and holds a setup command
  (such as `pnpm install`) that runs when a session you start gets its own worktree.
- **A calm start.** A new session opens on one question and a composer. Change the project from the
  question itself, or pick up one of your last three sessions. New here? Ari asks what you already
  use, sets it up and signs you in.
- **Chats without a project.** Ask something without choosing a folder first. A new project takes a
  name and an emoji, or a folder that is already on your computer.
- **Find and diagrams.** <kbd>Ctrl/Cmd</kbd> <kbd>F</kbd> searches the conversation or the
  terminal, and Mermaid diagrams in a reply are drawn in your theme's colors.
- **Awake while it works.** The computer does not go to sleep while an agent is running; turn this
  off in Settings → Advanced.
- **Files shared in chat.** Ask an agent to share a file it made. Open its card to preview it beside
  the chat, or play audio from the card.
- **A composer that keeps up.** `@file` mentions, each provider's own `/` commands, a prompt
  stash, and steering a turn while it runs.
- **Speech to text.** Dictation writes while you speak and keeps listening when you click elsewhere.
  Choose from nine models that run on your computer; downloads can be paused and resumed.
- **Sub-agents you can follow.** Native sub-agents and delegated child sessions get their own
  transcripts instead of a wall of nested output.
- **Machines.** Pair another computer over Tailscale or SSH and run projects, agents and terminals
  there. A Linux server needs [no screen](#a-linux-server-as-a-machine).
- **Teams.** Work with teammates and the agents each of them brings in shared threads with a task
  board. Host the open-source team server from Ari in one click, share it over a Cloudflare tunnel,
  or run it always-on with Docker; agents stay on each member's own machine.
- **Bots and teams.** Give each bot its own chat, computer browser, knowledge folder, memory, and
  routines with zero-token change watchers and bot-to-bot chaining. Review cards from every bot in
  the Global Inbox on desktop or mobile, bring bots together in teams, attach images and documents,
  and install browser playbooks, blueprints, connectors, and skills from the marketplace.
- **Make it yours.** Choose a bundled or custom theme (**Obsidian** and **Porcelain** are the
  defaults), bundled variable font, and chat width. Or type `/ari customize` and say what you want:
  an agent makes you a theme, adds a live widget, or rebuilds the whole window from Ari's own source.
  Ari goes back by itself if a rebuilt window does not start, and
  <kbd>Ctrl/Cmd</kbd> <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>T</kbd> always brings the original back.
  The command palette (<kbd>Ctrl/Cmd</kbd> <kbd>K</kbd>) reaches everything.
- **Aria.** A shared coordinator chat, is off by default; turn it on in
  **Settings → Aria**. She can answer aloud in a voice that runs on your computer.

## Supported agents

Ari detects every supported agent on your machine and reuses its existing sign-in. Anything
that isn't installed is simply not offered, and a provider you turn off is never launched or probed.

| Agent           | How Ari connects                   | Notes                                                                       |
| --------------- | ---------------------------------- | --------------------------------------------------------------------------- |
| **Claude Code** | Claude Agent SDK                   | Falls back to the ACP adapter, then the CLI.                                |
| **Codex**       | ACP adapter (`codex-acp`)          | Falls back to `codex app-server`, then `codex exec`.                        |
| **OpenCode**    | OpenCode server (`opencode serve`) | Classic 1.x and **OpenCode 2**; falls back to `opencode acp`, then the CLI. |
| **Grok Build**  | Native ACP (`grok agent stdio`)    | Falls back to the CLI.                                                      |
| **Qoder**       | Qoder Agent SDK                    | Falls back to its ACP mode (`--acp`). Uses your `qoder login`.              |
| **Pi**          | Native RPC (`pi --mode rpc`)       | Uses your installed Pi, with streaming, approvals and session resume.       |
| **Hermes**      | Native ACP (`hermes acp`)          | Falls back to the CLI.                                                      |
| **Muse Code**   | Native ACP (`muse acp`)            | Uses your `muse login`; upstream ACP is experimental.                       |
| **Antigravity** | Native ACP (`agy acp`)             | Gemini models. See the [integration and terms review](ANTIGRAVITY.md).      |
| **Ari Core**    | Built-in harness                   | Any OpenAI-, Anthropic- or Ollama-compatible endpoint you add.              |

Claude Code, Codex, OpenCode and Grok are on by default. Turn on the others in
**Settings → Providers**, which also has installers and an executable-path override for each.
Open Claude Code or Codex in those settings to add and sign in to another account.

<details>
<summary><b>Provider details</b></summary>

<br>

Native ACP providers discover their models and reasoning levels from the installed runtime.
Antigravity runs your official `agy` CLI through its
[documented ACP interface](https://antigravity.google/docs/cli/acp/) with Ari's own client
identity. Google currently limits third-party models to named ACP clients, so Ari offers Gemini
models there and refuses unsupported selections.

The ACP adapters for Claude and Codex run through `npx` at pinned versions. Each provider's
settings page shows how Ari connects to it.

Pi uses the installed CLI (Pi 1.1 or later) through its
[native RPC interface](https://pi.dev/docs/latest/rpc). Existing Pi sessions resume from Pi's own
session store. The model picker uses Pi's configured providers, including custom entries in
`~/.pi/agent/models.json`. If an endpoint rejects a reasoning level, Ari displays its error in the
transcript. Custom providers can map or hide individual levels with Pi's
[`thinkingLevelMap`](https://pi.dev/docs/latest/models-configuration).

</details>

## Install

Download the file for your system from the [latest release](https://github.com/j35dev/Ari/releases/latest):

| System                          | File                               |
| ------------------------------- | ---------------------------------- |
| Windows 10/11 (x64)             | `Ari-Setup-<version>.exe`          |
| macOS (Apple silicon and Intel) | `Ari-<version>-universal.dmg`      |
| Linux (x64)                     | `Ari-<version>.deb` or `.AppImage` |

Ari's builds are **not signed with a paid certificate**, so each system warns you the first time:

- **Windows.** SmartScreen says "Windows protected your PC". Click **More info → Run anyway**.
  The warning is about the missing code-signing certificate, not about anything found in the installer.
- **macOS.** The app is ad-hoc signed but not notarized by Apple. Drag Ari to Applications,
  right-click it and choose **Open**. On macOS 15 and later, open it once, then use
  **System Settings → Privacy & Security → Open Anyway**. Or clear the download flag in Terminal:
  `xattr -cr /Applications/Ari.app`.
- **Linux.** Prefer the `.deb` (`sudo apt install ./Ari-<version>.deb`). The AppImage needs FUSE 2
  (`sudo apt install libfuse2`, or `libfuse2t64` on Ubuntu 24.04), and on Ubuntu 24.04 and later
  AppArmor's user-namespace restriction stops it from starting its sandbox, which the `.deb` sets up for you.

**Updates.** On Windows and Linux, Ari offers each new release and installs it when you restart.
On macOS it can't update itself: when a new version is out it links you to the release.

### Install from a Linux terminal

On x64 Linux, run this with Bash and `curl` installed:

```bash
curl -fsSLo install-ari.sh https://raw.githubusercontent.com/j35dev/Ari/main/scripts/install-linux.sh && bash install-ari.sh
```

The script installs the latest `.deb` on Debian and Ubuntu. On Omarchy, Arch and other
distributions, it installs the AppImage in `~/.local/share/ari` and adds Ari to the app
launcher. On Omarchy and Arch, it prompts to install `fuse2` if needed. Rerun it to update
the installed copy.

On Omarchy, the default Hyprland rules ignore Ari’s **Maximize** button. To fill the screen,
use **Toggle full screen** in Ari’s title bar or press <kbd>Super</kbd>+<kbd>F</kbd> with Ari
focused. Older Omarchy configurations use <kbd>Shift</kbd>+<kbd>F11</kbd>. Press the same
shortcut again to exit.

<details>
<summary><b>Where your data lives, and uninstalling</b></summary>

<br>

Settings, sessions, worktrees Ari creates, and in-app browser data are in the app's profile folder:

| System  | Profile folder                      |
| ------- | ----------------------------------- |
| Windows | `%APPDATA%\Ari`                     |
| macOS   | `~/Library/Application Support/Ari` |
| Linux   | `~/.config/Ari`                     |

Warnings and errors are logged to `triage/logs.jsonl` inside it; that is what
[Ari Triage](#ari-triage) reads and what `ari triage --export` packages.

To uninstall, use **Settings → Apps → Ari → Uninstall** on Windows, move `Ari.app` to the Trash
on macOS, or remove the `.deb` package (or delete the AppImage) on Linux. If the script installed
your AppImage, also remove `~/.local/share/applications/com.ari.desktop.desktop`. Use the same
paths under `$XDG_DATA_HOME` if you set it. Uninstalling keeps your data. To remove it too,
delete the profile folder.

</details>

## Your phone as a remote

<p align="center">
  <img src="docs/images/mobile.webp" width="760" alt="The Ari phone app: the session list, a running session, and an approval request">
</p>

A paired phone is a remote control for the desktop. It creates sessions, sends prompts and
follow-ups, steers and interrupts turns, and answers approvals with the provider's exact choices,
while the agents keep running on your computer. Closing the phone changes nothing about the work.

**Setup.** Open **Settings → Phone**, press **Connect a phone**, scan the code with the phone's
camera and press **Allow** on the computer. Nothing has to be installed on the phone, and no Ari
account is needed. There are two links to choose from:

- **Keep the same link** (recommended). Connect once and it stays connected. It uses a public
  [Tailscale](https://tailscale.com) address and needs one free sign-in, on the computer only.
- **Quick link.** Ready right away with no sign-in, through Cloudflare. Its address changes when Ari
  or the computer restarts, and then the phone scans again.

Both are public addresses, but nothing gets in without your approval at the computer. Under
**Advanced** you can use your own Cloudflare address, or keep everything on your own tailnet by
installing Tailscale on the phone too.

**Pairing.** Every device is approved at the computer, by name and a short confirmation code.
An approved phone can see all your projects; the terminal is a separate permission, and removing a
phone is immediate. The phone's key never leaves it, because pairing stores a
non-extractable browser key, not a password.

A phone approved for all projects can open Aria while she is enabled on the desktop. On any
connection except Ari Connect, you can opt in to encrypted Web Push notifications for session
completions, failures, and requests that need you.

See [`apps/mobile/README.md`](./apps/mobile/README.md) for installing the app on your phone and
for what to check when a connection fails.

## A Linux server as a machine

Ari can run on a Linux server that has no screen, and you use it from the Ari on your own computer
over SSH. Nothing on the server is opened to the network.

**On the server**, install the `.deb` and `xvfb`, then start the host as an ordinary user:

```sh
sudo apt install ./Ari-<version>.deb xvfb
alias ari-host='ELECTRON_RUN_AS_NODE=1 /opt/Ari/ari /opt/Ari/resources/agent-cli/ari.cjs host'
ari-host serve --port 8787          # stays in the foreground
ari-host project add ~/my-project   # in another terminal: what the other computer will see
```

**On your computer**, check that `ssh my-server` signs in without asking for a password. Then open
**Settings → Machines**, enter `ssh://my-server` (or `ssh://user@host:port`) and press **Add
computer**. Ari shows a confirmation code and waits.

**Back on the server**, compare the code and approve it:

```sh
ari-host devices --json
ari-host approve --invitation <id> --code <code> --allow-terminal --json
```

Leave out `--allow-terminal` to keep terminals off. `ari-host deny --invitation <id>` refuses, and
`ari-host status --json` says whether the host is ready and how many sessions are working or waiting.

- Ari uses your own SSH client and config, including aliases, keys and `ProxyCommand`. It never
  changes how host keys are checked.
- After the connection is lost or Ari restarts, press **Reconnect**. Ari does not reconnect over SSH
  by itself, because that could start a server you stopped on purpose.
- The host keeps its data in `~/.ari-host`. A container that forbids user namespaces also needs
  `ARI_HOST_NO_SANDBOX=1`, which turns off the browser sandbox.
- Under systemd, set `KillMode=mixed` so that the host can close its sessions before its virtual
  display goes away.

See [`docs/design/machines-ssh.md`](./docs/design/machines-ssh.md) for how it works.

## Ari Triage

When something goes wrong, Ari can look into itself. Choose **Report a problem with Ari** from the
command palette, **Look into it** beside an error, or type `/ari triage <what went wrong>` in a
conversation. Say what happened, choose whether to share recent error messages, and your own agent
looks into it in a session under **Ari Triage**. One row above the composer holds the next step.

<details>
<summary><b>How triage works</b></summary>

<br>

It is also in **Settings → Advanced**, under _Something wrong with Ari?_. Starting it from `/ari triage`
keeps the current agent, model, effort and permissions, and leaves your project conversation
intact. Add screenshots in the session after it opens.

The agent can prepare an editable issue for `j35dev/Ari`, or work on a fix in a separate source
checkout. Triage runs `pnpm verify` against the fix before it can publish a draft PR, using your
connected GitHub account and creating a contributor fork when needed. You review the public
draft, account and changes before anything is published. Installing a fixed build is a separate step.

If Ari can't start, the bundled CLI can export diagnostics or launch an installed Claude Code or
Codex on its own:

```sh
ari triage --export
ari triage --agent codex
ari triage --agent claude --profile /path/to/affected/Ari/profile
```

When the `ari` launcher isn't on your PATH, run the same commands with Node against the installed
`resources/agent-cli/ari.cjs`. Terminal agent launches exclude logs by default; diagnostic exports
include recent sanitized warnings and errors.

</details>

## Privacy

Ari has **no telemetry or analytics SDK** and needs no account. It talks to the network for what
you use (your agents, the model endpoints you add, the phone connection) plus a few background
checks: GitHub for Ari updates, models.dev for model lists, and the npm registry for agent CLI versions.
Opening **Usage** also fetches ccusage from npm, which reads your local transcripts and looks up model
prices online; Ari turns its usage ping off.

Discord Rich Presence is **on by default**: with the Discord desktop app running it shows
"Running N agents" or "Idle" and how long Ari has been open, nothing about your projects. Turn it
off in **Settings → Notifications → Discord status**.

## Build from source

### Quick start

You need **Node ≥ 22.13** and **pnpm**. The lockfile is pinned to the version in
`packageManager`, so `corepack enable` picks the right one.

```sh
git clone https://github.com/j35dev/Ari.git
cd Ari
pnpm install   # electron and esbuild fetch their binaries; no approve-builds step needed
pnpm dev       # starts "Ari Dev"
```

`pnpm dev` runs as **Ari Dev** with its own profile (Windows: `%APPDATA%\Ari Dev`), so it can sit
next to an installed Ari; sessions and settings are not shared. On first launch, point it at a
project folder and start a session.

<details>
<summary><b>Packaging installers</b></summary>

<br>

Installers are built with [electron-builder](https://www.electron.build); the config is
[`apps/desktop/electron-builder.yml`](./apps/desktop/electron-builder.yml). From the repo root:

```sh
pnpm install
pnpm --filter @ari/desktop build             # renderer + main bundles
pnpm --filter @ari/mobile build              # phone PWA, packed into the installer
cd apps/desktop
pnpm exec electron-builder --win --x64       # NSIS installer → dist/Ari-Setup-<version>.exe
pnpm exec electron-builder --mac             # universal DMG   (needs macOS)
pnpm exec electron-builder --linux --x64     # AppImage + deb  (needs Linux)
```

`pnpm-workspace.yaml` already allows the packages that need install scripts (`electron`,
`esbuild`, `electron-winstaller`), and the terminal's pty comes from `@lydell/node-pty`
prebuilds. Native modules use the locked Node-API prebuilds: don't run `install-app-deps` or
override the configuration's disabled native rebuild.

Windows builds are unsigned unless `CSC_LINK` / `CSC_KEY_PASSWORD` are set; macOS builds are
ad-hoc signed and not notarized. Before a release, regenerate the bundled license notices with
`node scripts/third-party-notices.mjs`.

</details>

### Architecture

```mermaid
flowchart LR
  subgraph desktop["Ari desktop · Electron"]
    ui["Renderer<br/>React UI, sandboxed"] -- "typed RPC" --> main["Main process"]
    main --> engine["@ari/engine<br/>sessions · conversations · git"]
    engine --> providers["@ari/providers<br/>drivers · detection · catalogs"]
    engine --> core["@ari/ari-core<br/>built-in harness"]
    main --> gateway["@ari/remote-gateway"]
  end
  providers --> agents["Agent CLIs and SDKs<br/>Claude · Codex · OpenCode · …"]
  core --> endpoints["Model endpoints<br/>OpenAI · Anthropic · Ollama"]
  gateway -- "Tailscale" --> phone["apps/mobile<br/>phone PWA"]
```

A pnpm monorepo of small, strict packages:

| Package                                     | Role                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| `@ari/contracts`                            | Zod schemas and typed RPC channels: parse once at the boundary                 |
| `@ari/shared`                               | Result types, JSONL utilities, logger                                          |
| `@ari/ui`                                   | Design system: tokens, primitives, motion, themes                              |
| `@ari/providers`                            | Driver registry: SDK, ACP and CLI transports, detection, model catalogs        |
| `@ari/engine`                               | Sessions, SQLite conversation store, git service (diffs, worktrees)            |
| `@ari/ari-core`                             | The built-in harness for any OpenAI-, Anthropic- or Ollama-compatible endpoint |
| `@ari/remote-gateway`, `@ari/remote-client` | The phone connection: pairing, grants, the wire protocol                       |
| `apps/desktop`                              | The Electron shell: sandboxed renderer, typed IPC, React UI                    |
| `apps/mobile`                               | The installable phone PWA                                                      |

A few invariants worth knowing before you dig in:

- **Events in, state out.** Agent output arrives as typed events that are folded into
  conversations and saved in SQLite, so a transcript opens from its saved messages instead of
  replaying every event.
- **The renderer is sandboxed.** Every privileged operation is a typed RPC handled in the main
  process; the file explorer and editor are jailed to the workspace.
- **One driver per agent.** Adding an agent means implementing one driver; detection, transport
  and the model catalog slot in around it.

### Development

```sh
pnpm dev          # the desktop app in dev mode
pnpm verify       # typecheck + lint + test across the workspace (run before every commit)
pnpm test:watch   # vitest in watch mode
pnpm format       # prettier
```

## FAQ

<details>
<summary><b>Does Ari need its own account or API key?</b></summary>
<br>
No. Ari drives the agents you have already installed and signed in to, with their own logins
and subscriptions. Ari Core uses only the endpoints and keys you add yourself.
</details>

<details>
<summary><b>Which agents do I need to install?</b></summary>
<br>
Any of the <a href="#supported-agents">supported agents</a>. Ari detects what's on your machine
and offers only those; optional providers can be installed from <b>Settings → Providers</b>.
</details>

<details>
<summary><b>Why does my system warn me when I install it?</b></summary>
<br>
The builds aren't signed with a paid certificate. See <a href="#install">Install</a> for the
one-time steps on each system.
</details>

<details>
<summary><b>Does my code leave my machine?</b></summary>
<br>
Only through the agents and endpoints you choose to use. Ari has no telemetry. A phone's
Tailscale link is encrypted from the phone to your computer; a Cloudflare link passes through
Cloudflare, which could read it. See <a href="#privacy">Privacy</a>.
</details>

<details>
<summary><b>Can I run a development build next to the installed app?</b></summary>
<br>
Yes. <code>pnpm dev</code> runs as <b>Ari Dev</b> with a separate profile, so the two never share
sessions or settings.
</details>

<details>
<summary><b>Something broke. What should I send?</b></summary>
<br>
Use <a href="#ari-triage">Ari Triage</a>, or attach the output of <code>ari triage --export</code>
to a <a href="https://github.com/j35dev/Ari/issues">GitHub issue</a>.
</details>

## Star history

<a href="https://www.star-history.com/#j35dev/Ari&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=j35dev/Ari&type=Date&theme=dark">
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=j35dev/Ari&type=Date">
    <img alt="Star history of j35dev/Ari" src="https://api.star-history.com/svg?repos=j35dev/Ari&type=Date">
  </picture>
</a>

A star genuinely helps: it is how new people find Ari while it is still moving fast.

## Contributors

<table>
  <tr>
    <td align="center" width="120">
      <a href="https://github.com/j35dev"><img src="https://images.weserv.nl/?url=github.com/j35dev.png%3Fsize%3D160&w=80&h=80&fit=cover&mask=circle" width="64" height="64" alt="j35dev"><br><sub><b>j35dev</b></sub></a><br><sub>Maintainer</sub>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/jdholst"><img src="https://images.weserv.nl/?url=github.com/jdholst.png%3Fsize%3D160&w=80&h=80&fit=cover&mask=circle" width="64" height="64" alt="jdholst"><br><sub><b>jdholst</b></sub></a>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/aryamthecodebreaker"><img src="https://images.weserv.nl/?url=github.com/aryamthecodebreaker.png%3Fsize%3D160&w=80&h=80&fit=cover&mask=circle" width="64" height="64" alt="aryamthecodebreaker"><br><sub><b>aryamthecodebreaker</b></sub></a>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/claude"><img src="https://images.weserv.nl/?url=github.com/claude.png%3Fsize%3D160&w=80&h=80&fit=cover&mask=circle" width="64" height="64" alt="Claude"><br><sub><b>Claude</b></sub></a><br><sub>by Anthropic</sub>
    </td>
  </tr>
</table>

### Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](./CONTRIBUTING.md). For substantial
changes, open an issue first to agree on the scope. Keep diffs small, match the existing style,
and make sure `pnpm verify` is green before you push.

## License

[MIT](./LICENSE). Ari ships third-party packages under their own licenses, listed in
[`THIRD_PARTY_NOTICES.txt`](./THIRD_PARTY_NOTICES.txt) (also in the app's `resources` folder).
