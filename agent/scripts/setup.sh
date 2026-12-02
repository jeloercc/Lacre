#!/bin/sh
# Creates the Lacre agent's files in ~/.lacre (folder 0700, files 0600) and prints the next steps.
# Usage: agent/scripts/setup.sh --network fork --lacre 0x...   |   agent/scripts/setup.sh --network aevum
#
# The EVM keystore password is generated here (openssl) into a 0600 file and given to cast for this one
# command through CAST_PASSWORD; it never reaches Node. Nothing is sent to any chain.
set -eu
umask 077
HERE=$(cd "$(dirname "$0")" && pwd)
SETUP="$HERE/../src/setup.ts"
DIR="$HOME/.lacre"

node "$SETUP" preflight "$@"

for f in agent-evm.keystore agent-evm.password agent-xwing.key agent.json; do
  if [ -e "$DIR/$f" ]; then
    echo "setup: $DIR/$f already exists; refusing to overwrite an existing agent" >&2
    exit 1
  fi
done

mkdir -p "$DIR"
chmod 700 "$DIR"
openssl rand -hex 32 > "$DIR/agent-evm.password"
CAST_PASSWORD="$(cat "$DIR/agent-evm.password")" cast wallet new "$DIR" agent-evm.keystore > /dev/null
chmod 600 "$DIR/agent-evm.keystore" "$DIR/agent-evm.password"
ACCOUNT=$(cast wallet address --keystore "$DIR/agent-evm.keystore" --password-file "$DIR/agent-evm.password")

node "$SETUP" finish "$@" --account "$ACCOUNT" --dir "$DIR"
