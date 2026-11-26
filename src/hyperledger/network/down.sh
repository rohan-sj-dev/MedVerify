#!/usr/bin/env bash
# Stops the local Fabric network and deletes its data and the wallet
#
#   npm run hl:down

set -eo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
NETWORK="$ROOT/.data/fabric/fabric-samples/test-network"

if [ -d "$NETWORK" ]; then
  cd "$NETWORK"
  ./network.sh down
fi
rm -rf "$ROOT/wallet"

echo "Fabric is down."