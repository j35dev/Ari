import { REMOTE_ROOT } from './ssh-address'

/** One word for a POSIX shell, whatever it holds. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** InstaADE runs its host as this system service, from the system package. */
export const HOST_SERVICE = 'ari-instabox'

/**
 * The scripts Ari sends over SSH, each read by `sh -s` from standard input.
 * Everything runs inside `main`, called on the last line, so one that arrives
 * in part does nothing. They answer with `ari:<name>=<value>` lines.
 *
 * A computer has one Ari. The system package comes first, and is only ever
 * changed through the package manager and the service that runs it.
 */
const COMMON = String.raw`
set -u
opt=/opt/Ari
units=/etc/systemd/system
apparmor=/etc/apparmor.d/ari-host
unit=${HOST_SERVICE}
root=$HOME/${REMOTE_ROOT}
profile=$HOME/.ari-host
say() { printf 'ari:%s=%s\n' "$1" "$2"; }
fail() { say fail "$1"; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }
find_ari() {
  by='' ari=''
  if [ -x "$opt/ari" ]; then by=system ari=$opt
  elif [ -x "$root/current/ari" ]; then by=ari ari=$(cd "$root/current" && pwd -P)
  fi
}
cli() { ELECTRON_RUN_AS_NODE=1 "$ari/ari" "$ari/resources/agent-cli/ari.cjs" host "$@" </dev/null 2>/dev/null; }
managed() { [ "$by" = system ] && [ -e "$units/$unit.service" ] && has systemctl; }
free() { set -- $(df -Pk "$HOME" | tail -n 1); printf %s "$4"; }
# A host that answers on the usual port, when none of this user's own does.
foreign() {
  if has curl; then curl -s -m 3 http://127.0.0.1:8787/api/identity
  elif has wget; then wget -q -T 3 -O - http://127.0.0.1:8787/api/identity
  fi 2>/dev/null </dev/null | grep -q '"protocolVersion"'
}
# Whether Chromium can start its sandbox from an ordinary folder, or was told to go without.
sandbox() {
  if [ -e "$root/no-sandbox" ]; then echo ok
  elif [ "$(id -u)" = 0 ]; then echo root
  elif ! has unshare || unshare -U -r -p -n -f true 2>/dev/null; then echo ok
  elif [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] &&
    { has apparmor_parser || [ -x /sbin/apparmor_parser ]; }; then
    if grep -qsF "$(cd "$HOME" && pwd -P)/${REMOTE_ROOT}/" "$apparmor"; then echo ok; else echo profile; fi
  else echo blocked
  fi
}
`

/** Only shows that SSH gets in. */
export const WAKE_SCRIPT = 'exit 0\n'

/** Reads what is there. It changes nothing. */
export const CHECK_SCRIPT = String.raw`${COMMON}
main() {
  say system "$(uname -s) $(uname -m)"
  say home "$(cd "$HOME" && pwd -P)"
  say distro "$(. /etc/os-release 2>/dev/null; printf %s "$ID $VERSION_ID")"
  say name "$(. /etc/os-release 2>/dev/null; printf %s "$PRETTY_NAME")"
  say uid "$(id -u)"
  [ "$(uname -s)" = Linux ] || { say done 1; return; }
  if ldd --version 2>&1 | grep -qi musl; then say musl 1; fi
  find_ari
  say by "$by"
  state=''
  if [ "$by" = system ]; then
    say version "$(dpkg-query -W ari 2>/dev/null | cut -f2)"
    if managed; then
      say service 1
      if sudo -n true </dev/null 2>/dev/null; then say sudo 1; fi
    fi
  elif [ "$by" = ari ]; then
    say version "$(basename "$ari")"
  fi
  [ -z "$ari" ] || state=$(cli status --json)
  say status "$state"
  case $state in *'"ok":true'*) ;; *) if foreign; then say foreign 1; fi ;; esac
  has Xvfb || say missing xvfb
  libraries=$( (ldconfig -p || /sbin/ldconfig -p) 2>/dev/null)
  for library in libgtk-3.so.0 libnss3.so libgbm.so.1 libasound.so.2; do
    case $libraries in *"$library"*) ;; *) say missing "$library" ;; esac
  done
  has curl || has wget || say missing curl
  if has apt-get; then say apt 1; fi
  say sandbox "$(sandbox)"
  say free "$(free)"
  say done 1
}
main </dev/null
`

export interface SetupOptions {
  /** Null starts the Ari that is there. */
  install: {
    version: string
    appImage: { url: string; sha512: string }
    deb: { url: string; sha512: string }
  } | null
  stopSessions: boolean
  /** Remembered there, for the next start. */
  withoutSandbox: boolean
}

const SETUP = String.raw`
running() { case $(cli status --json) in *'"ok":true'*) return 0 ;; esac; return 1; }
low() { [ "$(free)" -lt 20000 ]; }
# Downloads $1 to $2 and compares it with the published checksum $3.
download() {
  say step download
  if has curl; then curl -fsSL --connect-timeout 20 --speed-limit 1000 --speed-time 60 -o "$2" "$1" &
  elif has wget; then wget -q -T 60 -O "$2" "$1" &
  else fail downloader
  fi
  loading=$!
  while kill -0 "$loading" 2>/dev/null; do
    say bytes "$(wc -c 2>/dev/null <"$2")"
    sleep 1
  done
  wait "$loading" || { loading=''; if low; then fail disk; fi; fail download; }
  loading=''
  say step verify
  set -- $(sha512sum <"$2") "$3"
  [ "$1" = "$3" ] || fail checksum
}
# Nobody's work is stopped without their word, and a host that does not answer may be working.
idle() {
  case $(cli status --json) in
    '' | *'"host_not_running"'* | *'"ok":true'*'"working":0,"waiting":0,'*) return 0 ;;
  esac
  [ "$stop_sessions" = 1 ] || fail busy
}
stop_ari() {
  running || return 0
  idle
  say step stop
  # Electron keeps the process that owns a profile in this link.
  owner=$(readlink "$profile/SingletonLock" | sed 's/.*-//')
  case $owner in '' | *[!0-9]*) fail stop ;; esac
  tr '\0' '\n' <"/proc/$owner/cmdline" | grep -qxF -e "--ari-host-profile=$profile" || fail stop
  kill "$owner"
  tries=0
  while [ -e "/proc/$owner" ]; do
    [ "$tries" -lt 40 ] || fail stop
    tries=$((tries + 1))
    sleep 0.5
  done
}
install_own() {
  case $(sandbox) in ok) ;; *) [ "$without_sandbox" = 1 ] || fail "sandbox-$(sandbox)" ;; esac
  has Xvfb || fail libraries
  directory=$root/$version
  mkdir -p "$root" || fail folder
  if [ ! -x "$directory/ari" ]; then
    [ "$(free)" -ge 900000 ] || fail disk
    find "$root" -maxdepth 1 -name '.new-*' -mtime +0 -exec rm -rf {} +
    new=$(mktemp -d "$root/.new-XXXXXX") || fail folder
    download "$app_url" "$new/Ari.AppImage" "$app_sha"
    say step unpack
    chmod 700 "$new/Ari.AppImage"
    (cd "$new" && ./Ari.AppImage --appimage-extract >/dev/null 2>&1) || { if low; then fail disk; fi; fail unpack; }
    if ldd "$new/squashfs-root/ari" 2>&1 | grep -q 'not found'; then fail libraries; fi
    rm -rf "$directory"
    mv "$new/squashfs-root" "$directory" || fail folder
  fi
  if [ -n "$ari" ]; then stop_ari; fi
  ln -sfn "$version" "$root/current" || fail folder
  find_ari
}
# Only for the service that owns this package; any other system package is the user's own.
install_package() {
  managed || fail package
  sudo -n true 2>/dev/null || fail sudo
  idle
  [ "$(free)" -ge 900000 ] || fail disk
  new=$(mktemp -d) || fail folder
  download "$deb_url" "$new/ari.deb" "$deb_sha"
  # The package manager reads the file as another user.
  chmod 755 "$new"
  chmod 644 "$new/ari.deb"
  idle
  say step stop
  sudo -n systemctl stop "$unit" >/dev/null 2>&1 || fail stop
  say step unpack
  sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$new/ari.deb" >/dev/null 2>&1 || installed=no
}
start_ari() {
  [ -n "$ari" ] || fail missing
  if ! running; then
    if foreign; then fail foreign; fi
    say step start
    if managed; then
      if ! systemctl is-active -q "$unit"; then
        sudo -n true 2>/dev/null || fail sudo
        sudo -n systemctl reset-failed "$unit" >/dev/null 2>&1
        sudo -n systemctl start "$unit" >/dev/null 2>&1 || fail start
      fi
      host=''
    else
      mkdir -p "$root" || fail folder
      if [ "$without_sandbox" = 1 ]; then : >"$root/no-sandbox"; fi
      if [ -e "$root/no-sandbox" ]; then export ARI_HOST_NO_SANDBOX=1; fi
      port=$(ELECTRON_RUN_AS_NODE=1 "$ari/ari" -e "$free_port" 2>/dev/null) || fail libraries
      : >"$root/host.log" || fail disk
      # Its own session, with none of SSH's pipes, so it outlives this connection.
      ELECTRON_RUN_AS_NODE=1 setsid "$ari/ari" "$ari/resources/agent-cli/ari.cjs" host serve --port "$port" </dev/null >"$root/host.log" 2>&1 &
      host=$!
    fi
  fi
  tries=0
  while [ "$tries" -lt 80 ]; do
    state=$(cli status --json)
    case $state in *'"ready":true'*) say status "$state"; return ;; esac
    if [ -n "$host" ]; then kill -0 "$host" 2>/dev/null || break; fi
    tries=$((tries + 1))
    sleep 0.5
  done
  if [ -n "$host" ]; then
    kill "$host" 2>/dev/null
    if grep -q 'browser sandbox' "$root/host.log"; then
      if [ "$by" = ari ]; then fail "sandbox-$(sandbox)"; fi
      fail sandbox-blocked
    fi
    if grep -q Xvfb "$root/host.log"; then fail libraries; fi
  fi
  if low; then fail disk; fi
  fail start
}
main() {
  umask 077
  loading='' new='' host='' installed=yes
  trap '[ -z "$loading" ] || kill "$loading" 2>/dev/null; [ -z "$new" ] || rm -rf "$new"' EXIT
  trap 'exit 1' HUP INT TERM PIPE
  say home "$(cd "$HOME" && pwd -P)"
  find_ari
  say by "$by"
  if [ -n "$version" ]; then
    if [ "$by" = system ]; then install_package
    elif { [ -z "$ari" ] || ! running; } && foreign; then fail foreign
    else install_own
    fi
  fi
  start_ari
  # A package that did not install still leaves the old host running again.
  [ "$installed" = yes ] || fail unpack
  if [ -n "$version" ] && [ "$by" = ari ]; then
    for old in "$root"/[0-9]*.[0-9]*.[0-9]*; do
      [ "$old" = "$root/$version" ] || rm -rf "$old"
    done
  fi
  say done 1
}
main </dev/null
`

/** Port 8787, or any free one when something else has it. Prints the number. */
const FREE_PORT = `const n=require('net');const t=(p,f)=>{const s=n.createServer();s.once('error',f);s.listen(p,'127.0.0.1',()=>{const a=s.address().port;s.close(()=>console.log(a))})};t(8787,()=>t(0,()=>process.exit(1)))`

/** Installs when asked to, and leaves a host running there. */
export function setupScript({ install, stopSessions, withoutSandbox }: SetupOptions): string {
  const values = {
    version: install?.version ?? '',
    app_url: install?.appImage.url ?? '',
    app_sha: install?.appImage.sha512 ?? '',
    deb_url: install?.deb.url ?? '',
    deb_sha: install?.deb.sha512 ?? '',
    stop_sessions: stopSessions ? '1' : '0',
    without_sandbox: withoutSandbox ? '1' : '0',
    free_port: FREE_PORT,
  }
  return `${COMMON}${Object.entries(values)
    .map(([name, value]) => `${name}=${shellQuote(value)}\n`)
    .join('')}${SETUP}`
}

/** Approves one device, by the invitation and the code it was given. */
export function approveScript(request: {
  invitationId: string
  code: string
  allowTerminal: boolean
}): string {
  return String.raw`${COMMON}
main() {
  find_ari
  [ -n "$ari" ] || fail missing
  cli approve --invitation ${shellQuote(request.invitationId)} --code ${shellQuote(request.code)}${request.allowTerminal ? ' --allow-terminal' : ''} --json
}
main </dev/null
`
}
