#!/usr/bin/env bash
# Puts a new version of the MedTrace chaincode on the running network,
# keeping the ledger: every drug, batch and pack stays. Run inside the Linux
# shell where Docker runs (on Windows: Ubuntu in WSL), with the network up:
#
#   npm run hl:upgrade        (or: bash src/hyperledger/network/upgrade.sh)
#
# Fabric's chaincode lifecycle: the new package is installed on a peer of each
# organisation, each organisation approves the new definition (the next
# sequence number), and once a majority has approved it is committed to the
# channel. Until the commit, the old version keeps answering.

set -eo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
FABRIC="$ROOT/.data/fabric"
NETWORK="$FABRIC/fabric-samples/test-network"

CHANNEL=medtrace
CHAINCODE=medtrace
CHAINCODE_PATH="$ROOT/src/hyperledger/chaincode"

[ -d "$NETWORK" ] || { echo "no network here: run npm run hl:up first"; exit 1; }
docker info >/dev/null || { echo "docker is not running (or needs sudo)"; exit 1; }

export PATH="$FABRIC/fabric-samples/bin:$PATH"
export FABRIC_CFG_PATH="$FABRIC/fabric-samples/config"
cd "$NETWORK"
. scripts/envVar.sh

# The definition now on the channel: the new one is the next sequence.
setGlobals 1
CURRENT=$(peer lifecycle chaincode querycommitted -C "$CHANNEL" -n "$CHAINCODE" -O json | jq -r .sequence)
SEQUENCE=$((CURRENT + 1))
VERSION="1.$((SEQUENCE - 1))"
echo "upgrading $CHAINCODE from sequence $CURRENT to $SEQUENCE (version $VERSION)"

# Org1 and Org2: build, package, install, approve, and commit (2 of 3 approvals is a majority).
./network.sh deployCC -c "$CHANNEL" -ccn "$CHAINCODE" -ccp "$CHAINCODE_PATH" -ccl typescript -ccv "$VERSION" -ccs "$SEQUENCE"

# Org3 installs and approves the same definition, so its peer runs the new version too.
setGlobals 3
peer lifecycle chaincode install "$CHAINCODE.tar.gz" || true # already installed is fine
PACKAGE_ID=$(peer lifecycle chaincode calculatepackageid "$CHAINCODE.tar.gz")
peer lifecycle chaincode approveformyorg -o localhost:7050 --ordererTLSHostnameOverride orderer.example.com \
  --tls --cafile "$ORDERER_CA" --channelID "$CHANNEL" --name "$CHAINCODE" \
  --version "$VERSION" --sequence "$SEQUENCE" --package-id "$PACKAGE_ID"

echo
echo "MedTrace chaincode is now version $VERSION (sequence $SEQUENCE) on Org1, Org2 and Org3. The ledger is unchanged."
