#!/usr/bin/env bash
# Starts the local Fabric network again after it stopped (a reboot, or WSL
# shutting down when no window was open), keeping its ledger. Run inside the
# Linux shell where Docker runs (on Windows: Ubuntu in WSL):
#
#   bash src/hyperledger/network/start.sh
#
# `up.sh` builds a new network from nothing; this only restarts the one there is.
# On WSL, Ubuntu shuts down when its last window closes, and Fabric with it:
# keep a window open (this script keeps its own open unless --detach is given).

set -eo pipefail

NODES=(ca_org1 ca_org2 ca_org3 orderer.example.com peer0.org1.example.com peer0.org2.example.com peer0.org3.example.com)

missing=()
for node in "${NODES[@]}"; do
  docker inspect "$node" >/dev/null 2>&1 || missing+=("$node")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "no network to start (missing: ${missing[*]}). Build one with: bash src/hyperledger/network/up.sh"
  exit 1
fi

# Come back by themselves whenever Docker starts, until stopped on purpose.
docker update --restart unless-stopped "${NODES[@]}" >/dev/null
docker start "${NODES[@]}" >/dev/null
echo "Fabric is running: ${NODES[*]}"

if [ "$1" != "--detach" ]; then
  echo "Keep this window open while you use MedVerify on Fabric. Close it (or Ctrl+C) to let it stop."
  exec sleep infinity
fi
