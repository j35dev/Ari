# Contributing to Ari

Thanks for helping build Ari — a local-first agent development environment.

## Before you start

For substantial features or refactors, open a GitHub issue first to discuss the
scope and approach.

## Development

You need **Node ≥ 22.13** and **pnpm**; `corepack enable` picks the pinned version.
From the repository root:

```sh
pnpm install
pnpm dev           # launch Ari Dev with a separate profile
pnpm verify        # typecheck, lint, and test every package
pnpm test:watch    # run tests in watch mode
pnpm format        # format the code
```

`pnpm dev` runs as **Ari Dev** with its own profile, so it can sit next to an installed Ari.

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

## Architecture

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

## Pull requests

- Keep each PR focused on one change and match the existing code style.
- Add or update tests for changed behavior.
- Run `pnpm verify` before pushing.
- Use conventional commit messages, such as `fix(ui): Preserve scroll position`.
- Explain what changed, why, and how you verified it in the PR description.
- Do not force-push shared branches; leave merging to the maintainers.

## Good first issues

Documentation, copy improvements, small UI fixes, and tightly scoped bugs are
useful places to start.

## Bugs and questions

Open a GitHub issue. For bugs, include your Ari version, operating system,
reproduction steps, and relevant logs with credentials and private content removed.
