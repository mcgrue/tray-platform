#!/bin/sh
# Run as root only for the copy into /etc. Never execute staged code as root.
set -eu
[ "$(id -u)" = 0 ]
umask 022
root=/etc/codex
assets=$root/tray-platform
for dir in "$root" "$assets"; do
  [ ! -L "$dir" ]
  if [ ! -d "$dir" ]; then mkdir -m 0755 "$dir"; fi
  [ "$(stat -c %u "$dir")" = 0 ] && [ -z "$(find "$dir" -maxdepth 0 -perm /022 -print)" ] || exit 1
done
stage=$(mktemp -d "$root"/install.XXXXXXXX)
for file in SHA256SUMS hooks.json previous node profile.json attention-hook.cjs attention-images.cjs attention-answers.cjs attention-completion-dismissal.cjs managed-hook.cjs; do
  [ -f "$1/$file" ] && [ ! -L "$1/$file" ] || exit 1
  install -m 0644 "$1/$file" "$stage/$file"
done
cd "$stage"
[ "$(sha256sum SHA256SUMS | cut -d' ' -f1)" = "$2" ]
sha256sum -c SHA256SUMS
chmod 0755 node
policy=$root/hooks.json
[ ! -L "$policy" ]
if [ -e "$policy" ]; then
  [ "$(cat previous)" = "$(sha256sum "$policy" | cut -d' ' -f1)" ]
else
  [ "$(cat previous)" = absent ]
fi
publish() {
  [ ! -L "$2" ]
  if [ -e "$2" ]; then
    [ -f "$2" ]
    cp -p "$2" "$stage/backup-$1"
  fi
  mv -T "$stage/$1" "$2"
}
for file in node profile.json attention-hook.cjs attention-images.cjs attention-answers.cjs attention-completion-dismissal.cjs managed-hook.cjs; do
  publish "$file" "$assets/$file"
done
publish hooks.json "$policy"
echo "Previous files retained in $stage"
