# Ari Mobile

The phone side of Ari: an installable PWA that drives an Ari desktop while the
agents keep running there. It is a remote control, not a viewer — sessions can
be created, prompted, steered and interrupted, approvals and questions
can be answered with the provider's own choices. The workspace includes rich
conversation, image references, file browsing, diffs, isolated task forks,
reviewed integration and an explicitly authorized desktop terminal.

It reaches the desktop one of two ways, and never needs the other:

- **Tailscale** (self-hosted, no account): the desktop wizard configures
  `tailscale serve` for the gateway, and the same build is served from that
  origin.
- **Ari Connect** (managed): the PWA is served from the Connect origin and
  calls a Cloudflare-tunnelled gateway. The Connect service is a separate,
  private repository and is not required by anything here.

## Running it

```sh
pnpm --filter @ari/mobile dev      # dev server on :5273
pnpm --filter @ari/mobile build    # static bundle in apps/mobile/dist
pnpm --filter @ari/mobile test     # the client against a real gateway
```

The bundle is static. Under Tailscale the gateway serves it from disk so the
app and API share an origin. Build with `VITE_ARI_CONNECT=true` for the hosted
layout: the Ari Connect Worker serves its assets and account APIs together.
The Connect repository's `pnpm build:mobile` script builds and copies this
bundle without deploying it.

## Mobile workflow

A bar at the thumb leads to Home, Aria and Bots, and starts a new chat. It is the
same card, in the same place, as the composer it gives way to inside a chat.

Home opens on one line that says how things stand. Under it, everything waiting
on you is a card in one deck, read from every authorized page: a command or an
edit is allowed once or denied with the provider's own options, a question is
answered with its choices or in words, and the card folds shut when the computer
has the answer. A card takes no answer in its first half second, so a tap meant
for something else cannot say yes. Standing grants are never offered here, only
inside the session. Then come the sessions at work, with what each is doing now,
and the rest by day. Press and hold a row to pin, rename or archive it. Search
lists the projects, loose chats and archived sessions, and finds any session by
name.

A new chat asks what to build and in which project, or in none when the computer
offers chats without a folder. It keeps a draft, takes dictation, and has the
model with its effort in one button beside the permission mode. Settings starts
with notifications, theme and the computer; connection details and private-beta
access controls for the owner come last.

Aria is in the bar when she is turned on at the computer and this
phone was approved for every project. It opens her chat, exactly the one the
desktop shows, with a Desk tab listing the sessions she started: what needs
you, what is working, and what finished. A phone approved for only some
projects is not offered Aria, because she reaches all of them.

Within a session, Chat, Changes, Files and Terminal are one tap apart. Reading
down the conversation puts that row away, and scrolling up brings it back; a
finished turn ends with a line naming the files it changed. The composer stays
reachable above a software keyboard. The composer attaches a photo from the camera or the library
(resized on the phone to fit the one-megabyte limit) and takes dictation where
the browser offers speech recognition; dictated text lands in the draft and is
never sent on its own. A message sent while the agent works joins that work: it
shows in the chat at once and says so until the agent has read it. Stop stays
beside Send. Tool output
and reasoning expand inline; approval details preserve the complete payload
and exact provider choices. Changes offers per-file diffs and integration
review, Files provides bounded text previews, and Terminal appears only if
the desktop explicitly granted shell access to this paired device.

Forking uses the native delegation policy and approval flow, inherits the
parent's permission ceiling, and creates an isolated worktree. Integration
shows the changed files and both snapshot identifiers, then rejects stale
snapshots or conflicts without overwriting unrelated parent work.

## How it authenticates

Nothing here holds a password. The phone generates a non-extractable ECDSA
P-256 key in Web Crypto and keeps it in IndexedDB; the desktop, on the user's
explicit approval, records the matching public key against a device id.

- The **device key** is the durable credential. It cannot be exported by
  script, so a same-origin compromise can use it while the page is open but
  cannot copy it to another machine.
- The **bearer token** is operational, short-lived, and never written down. It
  is minted on demand by signing a server-issued nonce, which is why a desktop
  restart costs a phone a signature rather than a new QR code.
- Pairing is finished by the _desktop_, never by the link: whoever photographs
  the QR code still has to be approved, by name and confirmation code, on the
  computer being reached.
  Reading a code sends the request at once; the phone
  shows the confirmation code and can do nothing more until the computer allows it.
- Under Ari Connect, WorkOS identifies the account; the broker admits only
  approved, verified-email invitations bound to an immutable identity.
  Desktop-approved devices additionally prove their keys to obtain signed,
  computer/device/project-bound leases lasting at most 120 seconds. A
  separate managed gateway requires both the lease and device authorization. Local
  all-project approval never bypasses signed project IDs or account restrictions.
  A new project needs a refreshed lease before managed access can reach it.
- Cloudflare supplies the outbound relay. Transport uses TLS; this build
  does not claim application-level end-to-end encryption through the relay.

## Data on the device

| Kept                                                                               | Not kept                                            |
| ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| Device key (IndexedDB, non-exportable)                                             | Bearer tokens (memory only)                         |
| Device id and name                                                                 | Transcripts, diffs, tool output                     |
| The desktop's address                                                              | Provider keys, filesystem contents                  |
| Drafts and messages still being confirmed (sessionStorage, by computer and device) | Attachment bytes or terminal input                  |
| Terminal identifiers and the chosen theme                                          | Account or managed-access tokens in browser storage |

Nothing is ever sent twice by itself. When the answer to a message, a new chat,
a fork or a terminal is lost, the phone asks the computer what became of it
under the key it was sent with: at once, again with growing pauses, and again
when the app or the connection comes back. A message also counts as sent when
the chat shows it, read by the agent or not. Only if a computer that does answer has nothing
to say for about 20 seconds does the phone say it could not confirm it, and
leave sending again to the user.
The service worker caches only public shell assets and bypasses account and
gateway APIs. New versions wait for an explicit update action.

Clearing site data loses the key, and the only recovery is pairing again —
deliberately not a silent weakening of anything. "Forget this computer" in
Settings does the same thing on purpose.

## Installing it

Android/Chrome: open the address and choose _Install app_ from the menu, or
accept the prompt when it appears. iPhone/Safari: _Share → Add to Home
Screen_. Browser use is fully supported without installing; the installed app
adds a standalone window and an icon.

Every icon comes from `scripts/gen-icon.mjs` at the repository root, and the
manifest and `index.html` address them with a `?v=` number. Raise that number
whenever the artwork changes: Android then refreshes an installed icon by
itself, while iOS keeps the old one until the app is removed from the home
screen and added again.

## Notifications

Off until a phone turns them on in Settings, and separate for each phone and
each computer. The desktop then sends a Web Push when a session starts waiting
on you (an approval or a question) and when a top-level session's turn finishes
or fails; a turn under about twenty seconds finishes quietly. Tapping one opens
that session. A notification carries the session's title and one plain line
("Wants to run a command", the question, "Finished") and never code, diffs,
paths or tool arguments. It is sent only to a phone that can open that session,
and only while phone access is on; removing a phone removes its subscription.

Notifications are available on direct connections such as Tailscale. The desktop
sends to the browser's push service (Apple, Google, or Mozilla). Web Push
encrypts the payload to the phone. The push service sees when the computer
sends something to that phone. On iPhone and iPad, add Ari to the home screen
to receive notifications.

## Desktop setup and boundaries

On the computer, open Settings → Phone and press Connect a phone. Keep the same
link (Tailscale Funnel) or take a quick link (Cloudflare); a private Tailscale
address, your own Cloudflare address and Ari Connect are under Advanced. Review
the device's confirmation code and optionally grant terminal access. Every approved
phone or computer can reach all existing and future projects on this host. Older
paired devices migrate to that scope while keeping their separate terminal grant. A terminal runs as the desktop user and is not a project sandbox.
Removing the device or turning phone access off closes its remote access.

Provider installation, provider credentials, permission ceilings and new
filesystem roots stay in desktop settings. Files are previews rather than a
mobile editor. Waking a sleeping computer is outside this build. Connect requires a configured HTTPS origin, Cloudflare resources,
WorkOS identity/webhook configuration and backend secrets before deployment.

## Validation

`pnpm verify` covers the monorepo's typecheck, lint and tests. Mobile tests
exercise real gateway pairing/authorization and command reconciliation, plus
component recovery, Markdown sanitization, shell references and service-worker
cache behavior. Browser layout checks cover 360/390-pixel widths, dark/light
appearance, reduced viewport height, offline drafts and lost responses.
Physical iPhone keyboard/safe-area behavior and live hosted identity/tunnel
operation remain release checks; fixtures do not substitute for those.

The desktop refreshes current project IDs when registering managed devices and
on its membership heartbeat. The private Connect service must accept updated
registrations, apply account restrictions, and sign the authorized IDs into each
renewed lease. This repository cannot verify or deploy that service; leases here
remain signed, project-bound and limited to 120 seconds.

Legacy browser keys stored before per-computer scoping have no reliable gateway
binding. Ari retains that old IndexedDB database without copying its key to the
currently selected computer. Pair each computer again to create its own
non-extractable key and receive a fresh host approval.
