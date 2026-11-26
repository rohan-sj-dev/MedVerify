#!/usr/bin/env bash
# Starts a fresh local Fabric network for MedVerify.
#
#   npm run hl:up
#
# Org1 (manufacturers), Org2 (pharmacies), Org3 (regulator, MedVerify server),
# one orderer, a CA per org, channel "medtrace" and chaincode "medtrace" on all three.
# Everything is rebuilt on each run, wallet/ included.

set -eo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
FABRIC="$ROOT/.data/fabric"
NETWORK="$FABRIC/fabric-samples/test-network"

CHANNEL=medtrace
CHAINCODE=medtrace
CHAINCODE_PATH="$ROOT/src/hyperledger/chaincode"
VERSION=1.0
SEQUENCE=1 # always 1 since every run the network is new

#checks

need() {
  for tool in "$@"; do
    command -v "$tool" >/dev/null || { echo "missing: $tool"; exit 1; }
  done
}

#steps

# Samples, binaries and docker images, downloaded only once
install_fabric() {
  [ -d "$NETWORK" ] && return
  mkdir -p "$FABRIC"
  cd "$FABRIC"
  curl -sSLO https://raw.githubusercontent.com/hyperledger/fabric/main/scripts/install-fabric.sh
  chmod +x install-fabric.sh
  ./install-fabric.sh --fabric-version 2.5.16 --ca-version 1.5.17 docker samples binary
}

#Old certificates die with the old CAs, so the wallet goes too
start_clean() {
  cd "$NETWORK"
  ./network.sh down
  rm -rf "$ROOT/wallet"
}

#Orderer, Org1 and Org2 with their CAs, and the channel
start_network() {
  cd "$NETWORK"
  ./network.sh up createChannel -c "$CHANNEL" -ca
}

#Org3 is added to the channel config, signed by the existing orgs
add_org3() {
  cd "$NETWORK/addOrg3"
  ./addOrg3.sh up -c "$CHANNEL" -ca
}

#Package, install and approve on Org1 and Org2, then commit
#No policy given, so the default applies: MAJORITY, 2 of 3 orgs endorse every write
deploy_chaincode() {
  cd "$NETWORK"
  ./network.sh deployCC -c "$CHANNEL" -ccn "$CHAINCODE" -ccp "$CHAINCODE_PATH" -ccl typescript -ccv "$VERSION" -ccs "$SEQUENCE"
}

#deployCC only does Org1 and Org2. Org3 installs and approves the same definition
approve_on_org3() {
  cd "$NETWORK"
  . scripts/envVar.sh
  setGlobals 3
  peer lifecycle chaincode install "$CHAINCODE.tar.gz"
  local package_id
  package_id=$(peer lifecycle chaincode calculatepackageid "$CHAINCODE.tar.gz")
  peer lifecycle chaincode approveformyorg -o localhost:7050 --ordererTLSHostnameOverride orderer.example.com \
    --tls --cafile "$ORDERER_CA" --channelID "$CHANNEL" --name "$CHAINCODE" \
    --version "$VERSION" --sequence "$SEQUENCE" --package-id "$package_id"
}

#main

need docker curl git jq
docker info >/dev/null || { echo "docker is not running (or needs sudo)"; exit 1; }

install_fabric
export PATH="$FABRIC/fabric-samples/bin:$PATH"
export FABRIC_CFG_PATH="$FABRIC/fabric-samples/config"

start_clean
start_network
add_org3
deploy_chaincode
approve_on_org3

echo
echo "Fabric is up: channel $CHANNEL, chaincode $CHAINCODE on Org1, Org2, Org3."