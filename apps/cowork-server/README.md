# Ari team server

The small server behind Ari's team spaces. A team shares projects, threads,
messages, tasks and who is online through it. **Agents never run here.** Each
person's agents run on their own machine, with their own Claude or Codex
account, and post into the team's threads. Code moves through your normal git
remote, not this server.

It stores everything, including files shared in threads, in one SQLite file and holds no secrets other than hashed
member tokens and invite codes.

## Run it

The easiest way is to let Ari run it: **Team**, then **Create a team**, then
**Host on this computer**. Ari runs this same server in the background while it
is open, and **Settings, Team** shows the addresses teammates can use. Only that
computer's Ari can create teams on it.

For a server that is always on, use the published image. `deploy/` has a
ready `docker-compose.yml` with Caddy for HTTPS and a short guide for a free
Oracle Cloud machine or any VPS.

```sh
docker run -d -p 7420:7420 -v ari-team:/data ghcr.io/j35dev/ari-team-server
docker logs <container>   # shows the signup token on first start
```

Or build the image yourself, from the repository root:

```sh
docker build -f apps/cowork-server/Dockerfile -t ari-team-server .
```

Without Docker (Node 22.13 or newer):

```sh
pnpm install
pnpm --filter @ari/cowork-server build
node apps/cowork-server/dist/main.js
```

Put it behind HTTPS (Caddy, nginx, a platform's TLS) before teammates use it
over the internet. Ari connects with `wss://` when the address starts with
`https://`, and refuses plain `http://` addresses unless they are on this
computer or a private network (`10/8`, `172.16/12`, `192.168/16`,
`169.254/16`, `100.64/10`, `.local`, IPv6 loopback, unique-local and
link-local), so a member's pass never crosses the internet unencrypted.

## Making it reachable

- **Same network.** Teammates on the same Wi-Fi or office network use
  `http://<this computer's address>:7420`. Ari's Settings, Team lists it.
- **Quick tunnel.** In Ari, turn on **Reachable over the internet**. Ari
  downloads Cloudflare's `cloudflared` (a pinned release, checked against the
  SHA-256 Ari ships) and runs a quick tunnel, which gives the server an
  `https://….trycloudflare.com` address. No account or domain is needed, but
  the address changes every time Ari starts. Ari moves its own teams to the new
  address and shows it; teammates choose **Change server address** in the team
  menu. Standalone: `cloudflared tunnel --url http://localhost:7420`.
- **Your own domain.** For an address that never changes, make a named tunnel in
  Cloudflare Zero Trust, point its public hostname at `http://localhost:7420`,
  and paste its token and hostname in Ari's Settings, Team. Or run the server on
  a machine of its own behind Caddy, as `deploy/` shows.
- **A VPN.** On Tailscale or a similar network, teammates use this computer's
  VPN address (`100.x.y.z`), which Ari treats as private. `tailscale serve`
  can add HTTPS on a `.ts.net` name.

Only reachability changes. Joining always needs an invite link, invites last a
week, and only the owner of the signup token can create teams.

### When a server moves

Every server makes a random id on first start, keeps it with its data, and
reports it in `GET /v1/health`. When a member gives Ari a new address for a
team, Ari asks that address for its id first and sends the member's pass only
if it matches the server the team was on. A different server at that address
learns nothing.

## Configuration

| Variable                      | Default   | Meaning                                                               |
| ----------------------------- | --------- | --------------------------------------------------------------------- |
| `PORT`                        | `7420`    | Port to listen on                                                     |
| `HOST`                        | `0.0.0.0` | Address to bind                                                       |
| `ARI_COWORK_DATA`             | `./data`  | Folder for `cowork.sqlite`                                            |
| `ARI_COWORK_SIGNUP_TOKEN`     | generated | The token creating a team needs. Joining needs an invite.             |
| `ARI_COWORK_OPEN_SIGNUP`      | unset     | Set to `1` to let anyone who reaches the server create a team.        |
| `ARI_COWORK_GITHUB_CLIENT_ID` | unset     | If set, people sign in with GitHub before creating or joining a team. |
| `ARI_COWORK_TEAM_STORAGE_MB`  | `1024`    | Space each team has for files, in megabytes.                          |
| `ARI_COWORK_TRUST_PROXY`      | unset     | Set to `1` behind a reverse proxy that sets `X-Forwarded-For`.        |

Without `ARI_COWORK_SIGNUP_TOKEN`, the server makes a random token on first
start, prints it once in its log and keeps it in `signup-token` in the data
folder. Only someone with it can create a team. To let anyone who can reach the
server create teams, set `ARI_COWORK_OPEN_SIGNUP=1`; teams are still private to
the people invited into them.

### GitHub sign-in

Sign-in is optional. With it, a person can open their teams on a second machine
without a new invite. Create an OAuth app on GitHub, tick **Enable Device Flow**,
and pass its client id. There is no client secret to store, Ari asks for no
scopes, and the GitHub token is dropped once the account is known.

### Files

A message can carry up to 6 files of at most 20 MB each. Only people in the team
can download them. Uploads that were never sent are removed after a day. If a
reverse proxy sits in front, let it accept request bodies of 20 MB (for nginx,
`client_max_body_size 20m`).

### Backups

Everything is in `cowork.sqlite`. Copy it with
`sqlite3 cowork.sqlite ".backup backup.sqlite"`, which is safe while the server
runs.

## Agents

Asking an agent to work creates a _run_: shared state that says who asked, whose
agent it is and how far it got. The server never starts anything. The owner's
Ari does, and only on its own say: work asked for from that same Ari starts at
once, and anything else waits for the owner to allow it. A server someone else
controls still cannot start an agent on your machine.

## How it works

- `GET /v1/health` reports the protocol version, whether signup is open, and
  the server's id.
- `POST /v1/teams` creates a team and returns the owner's credentials.
- `GET /v1/invites/:code` previews an invite; `POST /v1/invites/:code/join`
  joins with a name and returns credentials.
- `GET /join/:code` is the page an invite link shows in a browser.
- `POST /v1/teams/:team/files` uploads a file and `GET /v1/teams/:team/files/:id`
  downloads one, both with the member's own credentials.
- `GET /v1/ws` is the live connection. After a `hello` with its credentials,
  a member receives a snapshot of the team, then every change as an event.

The wire protocol lives in `packages/contracts/src/cowork.ts`, shared with the
desktop app so both sides validate the same shapes.
