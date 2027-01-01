<div align="center">

<img src="brand/icon.svg" width="88" height="88" alt="">

# Ari

### The coding agent app that redesigns itself when you ask

Run Claude Code, Codex, OpenCode and more in one calm window. Then make that window yours.<br>
Free, open source, and no Ari account.

[**Download for Windows, macOS or Linux**](https://github.com/j35dev/Ari/releases/latest)

[Website](https://ari.j35.dev) · [Make it yours](#make-it-yours) · [What it does](#what-it-does) · [Phone](#your-phone-is-the-remote) · [Install](#install) · [Contribute](#contribute)

<br>

<img src=".github/images/customize.webp" width="960" alt="Ari turning into a warm paper notebook, gaining a focus timer, and becoming a task board, each from one typed request">

</div>

## Make it yours

Type `/ari customize` and say what you want in plain words. Your own agent does the rest.

| Ask for          | For example                           | What changes                                   |
| ---------------- | ------------------------------------- | ---------------------------------------------- |
| **A new look**   | _Make it feel like a sunlit notebook_ | Colors, font and wallpaper                     |
| **A new tool**   | _Add a focus timer_                   | A small live panel in the sidebar or title bar |
| **A new layout** | _Turn my tasks into a task board_     | The whole window, rebuilt from Ari's source    |

Nothing is permanent. If a rebuilt window doesn't start, Ari goes back by itself, and
<kbd>Ctrl/Cmd</kbd> <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>T</kbd> always brings the original back.

## What it does

Ari is a desktop app for working with coding agents. It uses the agents you already have, with
their own sign-in, and gives them one place to work: your projects, their chats, the changes they
made, a terminal and a browser.

<img src=".github/images/window.webp" alt="The Ari window: projects on the left, a finished task in the middle, and the changed file on the right">

<table>
  <tr>
    <td width="50%" valign="top">
      <img src=".github/images/light-agents.webp" alt="The model picker, with a tab for each coding agent">
      <p><b>Every agent in one picker.</b> Choose the agent, model and effort from the message box,
      and give the next task to a different one.</p>
    </td>
    <td width="50%" valign="top">
      <img src=".github/images/light-approval.webp" alt="An agent asking for permission to push a branch">
      <p><b>You stay in charge.</b> Decide what an agent may do alone, and what it must ask about
      first.</p>
    </td>
  </tr>
</table>

- **Bots that work while you're away.** Give a bot its own chat, memory and schedule. It can watch
  for changes, hand work to another bot, and leave you a card when it needs a decision.
- **Your team and their agents.** Share a project, its threads and a task board. Everyone's agents
  stay on their own computer, and you can host the team server yourself.
- **Just talk.** Dictate with a speech model that runs on your computer. Your voice never leaves it.
- **It can repair itself.** When Ari breaks, your own agent finds the cause, tests a fix in a
  separate copy, and asks before anything is published.

<details>
<summary><b>Everything else it does</b></summary>

<br>

- **Review and ship.** Read changes side by side or in one column, then commit, push and open a pull
  request. Pull requests and issues come from the GitHub CLI.
- **Files, terminals and a browser.** An editor, terminals and a browser sit beside the chat. Pick an
  element on a page to mention it, or let the agent click through your app.
- **Work in parallel.** Split the window between agents, and start a session in its own Git worktree.
- **Follow the helpers.** When an agent starts sub-agents, each gets its own readable transcript.
- **Other computers.** Run projects and agents on another machine over Tailscale or SSH, including a
  Linux server with no screen.
- **Chats without a project.** Ask something without choosing a folder first.
- **Find and diagrams.** <kbd>Ctrl/Cmd</kbd> <kbd>F</kbd> searches the chat or the terminal, and
  Mermaid diagrams are drawn in your theme's colors.
- **Files in chat.** An agent can share a file it made, and you preview it beside the chat.
- **Awake while it works.** Your computer does not go to sleep while an agent is running.
- **Aria.** One chat that looks after all your sessions. Turn it on in **Settings → Aria**.

</details>

## Your phone is the remote

Say yes from the sofa. Start tasks, answer questions and approve commands while the agents keep
running on your computer. Nothing to install: open **Settings → Phone** and scan the code.

<img src=".github/images/phone.webp" alt="The Ari phone app: what needs you, your bots, and a running task">

<details>
<summary><b>How the connection works, and what a phone can reach</b></summary>

<br>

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

</details>

## Supported agents

Claude Code, Codex, OpenCode, Grok, Qoder, Pi, Hermes, Muse, Antigravity, and any OpenAI-, Anthropic-
or Ollama-compatible endpoint you add. Ari finds the ones on your computer and can help you set up
your first.

<details>
<summary><b>How Ari connects to each one</b></summary>

<br>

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
| **Antigravity** | Native ACP (`agy acp`)             | Gemini models. See the [integration and terms review](./ANTIGRAVITY.md).    |
| **Ari Core**    | Built-in harness                   | Any OpenAI-, Anthropic- or Ollama-compatible endpoint you add.              |

Claude Code, Codex, OpenCode and Grok are on by default. Turn on the others in
**Settings → Providers**, where you can also install an agent or add a second account.

</details>

## Install

| System                          | Download                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| Windows 10/11 (x64)             | [`Ari-Setup-<version>.exe`](https://github.com/j35dev/Ari/releases/latest)          |
| macOS (Apple silicon and Intel) | [`Ari-<version>-universal.dmg`](https://github.com/j35dev/Ari/releases/latest)      |
| Linux (x64)                     | [`Ari-<version>.deb` or `.AppImage`](https://github.com/j35dev/Ari/releases/latest) |

**Your system will warn you the first time**, because Ari isn't signed with a paid certificate yet.
On Windows, choose **More info → Run anyway**. On a Mac, open Ari once, then use **System Settings →
Privacy & Security → Open Anyway**.

<details>
<summary><b>Step by step for each system</b></summary>

<br>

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

</details>

### Install from a Linux terminal

On x64 Linux, with Bash and `curl` installed:

```bash
curl -fsSLo install-ari.sh https://raw.githubusercontent.com/j35dev/Ari/main/scripts/install-linux.sh && bash install-ari.sh
```

It installs the `.deb` on Debian and Ubuntu, and the AppImage elsewhere. Run it again to update.

<details>
<summary><b>Notes for Omarchy and Arch</b></summary>

<br>

The AppImage goes in `~/.local/share/ari`, Ari is added to the app launcher, and the script asks to
install `fuse2` if it is missing.

The default Hyprland rules on Omarchy ignore Ari's **Maximize** button. To fill the screen, use
**Toggle full screen** in Ari's title bar or press <kbd>Super</kbd>+<kbd>F</kbd> with Ari focused.
Older Omarchy configurations use <kbd>Shift</kbd>+<kbd>F11</kbd>. Press the same shortcut to exit.

</details>

<details>
<summary><b>Run Ari on a Linux server without a screen</b></summary>

<br>

You use it from the Ari on your own computer, over SSH. Nothing on the server is opened to the network.

Check that `ssh my-server` signs in without asking for a password. Then open **Settings → Machines**,
type `my-server` (or `user@host:port`), or pick a name from your SSH config, and press **Add
computer**. Ari looks at the server and says what it found. Nothing there changes until you press the
next button:

- **Install Ari and connect** downloads this Ari's own version to `~/.local/share/ari-host` on the
  server, compares it with the checksum of the release, starts it in the background and pairs.
- **Start Ari and connect** or **Connect** uses the Ari that is already there, whoever installed it. Ari
  never adds a second one.

It needs 64-bit x86 Linux with glibc, such as Ubuntu or Debian, and about 900 MB of free space. A plain
server also lacks Xvfb and a few libraries, and Ubuntu 24.04 needs a permission for the browser
sandbox. Only root can add those, so Ari shows one command to run there first.

- Ari approves your computer over the same SSH account, and only for the request it just made.
  Terminals are off unless you turn on **Allow terminals**.
- Ari uses your own SSH client and config, including aliases, keys and `ProxyCommand`. It never
  changes how host keys are checked, and it sends no logins or keys from your computer.
- A sandbox that paused itself refuses SSH while it wakes up. Ari keeps trying for about 90 seconds.
- After the connection is lost or Ari restarts, press **Reconnect**. That also starts a host that
  stopped, for example after the server restarted. Ari also connects again when you send a message, or
  while an agent that works there is awaited. It does nothing else by itself, so a sandbox can sleep.
- When the Ari on the server is older, its card shows **Update Ari there**. Sessions that are working are
  only stopped if you say so. If you installed the `.deb` yourself, Ari shows the command instead.
- A container that forbids user namespaces, or signing in as root, needs **Run without the browser
  sandbox**. Ari asks first and remembers it there.
- The host keeps its data in `~/.ari-host`, and its log in `~/.local/share/ari-host/host.log`.

**By hand**, install the `.deb` and `xvfb` on the server, then start the host as an ordinary user:

```sh
sudo apt install ./Ari-<version>.deb xvfb
alias ari-host='ELECTRON_RUN_AS_NODE=1 /opt/Ari/ari /opt/Ari/resources/agent-cli/ari.cjs host'
ari-host serve --port 8787          # stays in the foreground
ari-host project add ~/my-project   # in another terminal: what the other computer will see
```

**Add computer** then finds it running and offers **Connect**. For an Ari that was installed from your
computer, use `~/.local/share/ari-host/current` instead of `/opt/Ari`. Other commands:

- `ari-host status --json` says whether the host is ready and how many sessions are working or waiting.
- `ari-host devices --json` lists a device that waits with its code, and
  `ari-host approve --invitation <id> --code <code> --allow-terminal --json` approves it. Leave out
  `--allow-terminal` to keep terminals off. `ari-host deny --invitation <id>` refuses.
- `ARI_HOST_NO_SANDBOX=1` turns off the browser sandbox.
- Under systemd, set `KillMode=mixed` so that the host can close its sessions before its virtual
  display goes away.

</details>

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
[Ari Triage](#when-something-goes-wrong) reads and what `ari triage --export` packages.

To uninstall, use **Settings → Apps → Ari → Uninstall** on Windows, move `Ari.app` to the Trash
on macOS, or remove the `.deb` package (or delete the AppImage) on Linux. If the script installed
your AppImage, also remove `~/.local/share/applications/com.ari.desktop.desktop`. Use the same
paths under `$XDG_DATA_HOME` if you set it. Uninstalling keeps your data. To remove it too,
delete the profile folder.

</details>

### When something goes wrong

Ari is in beta. Type `/ari triage` and say what happened, and your own agent looks into it. If Ari
won't start, run `ari triage --export` in a terminal. You can also
[open an issue](https://github.com/j35dev/Ari/issues).

## Privacy

Ari has **no telemetry** and needs no account. Your code goes only to the agents and model
endpoints you choose. In the background, Ari checks GitHub for updates, models.dev for model lists
and the npm registry for agent versions. Opening your usage downloads
[ccusage](https://github.com/ryoppippi/ccusage) from npm, which reads your agents' logs on your
computer and looks up model prices online.

Discord status is **on by default**: if Discord is open, it shows "Running N agents" or "Idle" and
how long Ari has been open, and nothing about your projects. Turn it off in
**Settings → Notifications → Discord status**.

## FAQ

<details>
<summary><b>Does Ari need its own account or API key?</b></summary>
<br>

No. Ari drives the agents you already have, with their own logins and subscriptions. Ari Core uses
only the endpoints and keys you add yourself.

</details>

<details>
<summary><b>Does my code leave my computer?</b></summary>
<br>

Only through the agents and endpoints you choose. A phone's Tailscale link is encrypted from the phone
to your computer; a Cloudflare link passes through Cloudflare, which could read it.

</details>

<details>
<summary><b>Why does my system warn me when I install it?</b></summary>
<br>

The builds aren't signed with a paid certificate yet. [Install](#install) has the one-time steps.

</details>

<details>
<summary><b>Something broke. What should I send?</b></summary>
<br>

Type `/ari triage` in Ari, or attach the output of `ari triage --export` to a
[GitHub issue](https://github.com/j35dev/Ari/issues).

</details>

## Contribute

Ari is built in the open, and help is welcome: code, a bug report, or a photo of what you turned your
Ari into. [CONTRIBUTING.md](./CONTRIBUTING.md) explains how to build it and how it is put together.

```sh
git clone https://github.com/j35dev/Ari.git
cd Ari
pnpm install
pnpm dev
```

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
      <a href="https://github.com/Rabiyands"><img src="https://images.weserv.nl/?url=github.com/Rabiyands.png%3Fsize%3D160&w=80&h=80&fit=cover&mask=circle" width="64" height="64" alt="Rabiyands"><br><sub><b>Rabiyands</b></sub></a>
    </td>
    <td align="center" width="120">
      <a href="https://github.com/claude"><img src="https://images.weserv.nl/?url=github.com/claude.png%3Fsize%3D160&w=80&h=80&fit=cover&mask=circle" width="64" height="64" alt="Claude"><br><sub><b>Claude</b></sub></a><br><sub>by Anthropic</sub>
    </td>
  </tr>
</table>

If you like Ari, a star helps other people find it.

## License

[MIT](./LICENSE). Third-party licenses are in [`THIRD_PARTY_NOTICES.txt`](./THIRD_PARTY_NOTICES.txt).
