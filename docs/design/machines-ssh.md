# Machines over SSH

Status: implemented. This replaces one decision in the headless Machines design (commit
`bee2805da`), which said that no SSH transport would be introduced. The rest of that design (a
service installer, an updater, an engine without Electron) is still not built.

## Host

`ari host serve` runs the ordinary Electron main process with one hidden, empty window, so the
engine, gateway and pairing are the desktop's own. There is no tray, updater, Tailscale, phone link
or Discord. The CLI starts Xvfb when there is no `DISPLAY`, starts the app, and passes SIGTERM on.
Linux only. The profile is `~/.ari-host`, separate from the desktop's.

The gateway listens on `127.0.0.1` only. The other `ari host` commands use a Unix socket at
`~/.ari-host/control/host.sock` (folder 0700, socket 0600) with one JSON request per connection. It
has no route in the gateway, and it does not understand agent control tokens. The CLI also refuses
to run when `ARI_CONTROL_TOKEN` or `ARI_CONTROL_ENDPOINT` is set.

That is a boundary between users, not inside one. An agent runs as the same user as the host, so one
that is allowed to run any command could clear those variables and use the socket. Run agents you do
not trust that far as another user.

The signing identity is sealed with a key file (`secrets/host.key`, 0600), not the system keyring. A
server has no keyring to unlock, and one that is only sometimes unlocked would make the identity
unreadable.

One invitation is open at a time. A new `ari host pair` cancels the last one and any device waiting
on it.

## Client

An `ssh://` route starts the system OpenSSH client without a shell and runs `ari host bridge` on the
host. HTTP/2 over that process's stdin and stdout carries every connection to the gateway. The bridge
connects each stream to the gateway port and nothing else.

- **No local port.** `ssh -L` would open a port that any user or program on the client computer could
  use to reach the gateway. The bridge needs none, on any platform.
- **One process per computer.** `ssh -W` also needs no port, but signs in again for every request.
- **Options.** `BatchMode`, a connect timeout, keepalives, `ExitOnForwardFailure`, and
  `ClearAllForwardings` so that forwards saved for the alias do not open again. Agent and X11
  forwarding are off. Host key checking is left to the user's config.
- **Addresses.** Letters, digits, dots, dashes and underscores, with an optional user and port. The
  address follows `--`, and the remote command is constant text.
- **Errors.** SSH's own output is matched to a fixed message and dropped. It is never logged.

## Route signing

The client pins the host's key as it does on Tailscale. A host cannot know the alias the user typed,
so for SSH it signs one fixed audience, `http://ssh.ari.invalid`. That name can never resolve, so no
network route can claim it. The pinned key and host ID tell hosts apart. A computer paired over
HTTPS cannot use an SSH route, and a host in this mode signs no other audience.

## Reconnecting

The minute check that reconnects Tailscale computers skips a disconnected SSH computer: its
`ProxyCommand` may start a machine that was stopped on purpose.
