#!/usr/bin/env bash
set -euo pipefail

if [[ $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
  echo 'Ari publishes Linux installers for x86_64 only.' >&2
  exit 1
fi

repo=https://github.com/j35dev/Ari
version=$(curl -fsSL "$repo/releases/latest/download/latest-linux.yml" | sed -n 's/^version: //p')
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'Could not read the latest Ari release version.' >&2
  exit 1
fi
release="$repo/releases/download/v$version/Ari-$version"

as_root() {
  if (( EUID == 0 )); then
    "$@"
  else
    sudo "$@"
  fi
}

if command -v apt-get >/dev/null && command -v dpkg >/dev/null; then
  temp_dir=$(mktemp -d)
  trap 'rm -rf -- "$temp_dir"' EXIT
  chmod 755 "$temp_dir" # Let APT's download user read the local package.
  curl -fsSL "$release.deb" -o "$temp_dir/Ari.deb"
  chmod 644 "$temp_dir/Ari.deb"
  as_root apt-get install "$temp_dir/Ari.deb"
else
  # Arch and Omarchy use FUSE 2 to mount the AppImage.
  if command -v pacman >/dev/null && ! pacman -Q fuse2 >/dev/null 2>&1; then
    as_root pacman -S --needed fuse2
  fi

  data_dir=${XDG_DATA_HOME:-"$HOME/.local/share"}
  app_dir="$data_dir/ari"
  app_image="$app_dir/Ari.AppImage"
  applications="$data_dir/applications"
  mkdir -p "$app_dir" "$applications"
  temp_dir=$(mktemp -d "$app_dir/.install.XXXXXXXX")
  trap 'rm -rf -- "$temp_dir"' EXIT
  curl -fsSL "$release.AppImage" -o "$temp_dir/Ari.AppImage"
  chmod 755 "$temp_dir/Ari.AppImage"

  # Desktop entries apply string escaping before parsing the quoted Exec path.
  exec_path=$(printf '%s' "$app_image" | sed -e 's/[\\`"$]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')
  cat >"$temp_dir/com.ari.desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Ari
Exec="$exec_path"
Icon=applications-development
StartupWMClass=Ari
Terminal=false
Categories=Development;
EOF
  mv -f -- "$temp_dir/Ari.AppImage" "$app_image"
  mv -f -- "$temp_dir/com.ari.desktop.desktop" "$applications/com.ari.desktop.desktop"
fi

printf 'Ari %s is installed. Open Ari from your app launcher.\n' "$version"
