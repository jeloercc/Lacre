#!/bin/sh
# Creates the Lacre agent's files in ~/.lacre (folder 0700, files 0600) and prints the next steps.
# Usage: agent/scripts/setup.sh --network fork --owner 0x... --lacre 0x...
#        agent/scripts/setup.sh --network aevum --owner 0x...
# --owner is the account that will set the agent's mandate (acceptOwner is permanent).
#
# The EVM keystore password is generated here (openssl) into a 0600 file and given to cast for this one
# command through CAST_PASSWORD; it never reaches Node. Nothing is sent to any chain.
set -eu
umask 077
HERE=$(cd "$(dirname "$0")" && pwd)
SETUP="$HERE/../src/setup.ts"
DIR="$HOME/.lacre"

node "$SETUP" preflight "$@"

if [ -L "$DIR" ] || { [ -e "$DIR" ] && [ ! -d "$DIR" ]; }; then
  echo "setup: $DIR must be a real folder, not a link or a file" >&2
  exit 1
fi

for f in agent-evm.keystore agent-evm.password agent-xwing.key agent.json; do
  if [ -e "$DIR/$f" ]; then
    echo "setup: $DIR/$f already exists; refusing to overwrite an existing agent" >&2
    exit 1
  fi
done

# If any step fails, remove what this run created, so a retry starts clean.
CREATED=""
cleanup() {
  for f in $CREATED; do rm -f "$DIR/$f"; done
}
trap 'status=$?; [ "$status" -eq 0 ] || cleanup' EXIT

mkdir -p "$DIR"
chmod 700 "$DIR"
CREATED="agent-evm.password agent-evm.keystore agent-xwing.key agent.json"
openssl rand -hex 32 > "$DIR/agent-evm.password"
CAST_PASSWORD="$(cat "$DIR/agent-evm.password")" cast wallet new "$DIR" agent-evm.keystore > /dev/null
chmod 600 "$DIR/agent-evm.keystore" "$DIR/agent-evm.password"
ACCOUNT=$(cast wallet address --keystore "$DIR/agent-evm.keystore" --password-file "$DIR/agent-evm.password")

node "$SETUP" finish "$@" --account "$ACCOUNT" --dir "$DIR"
