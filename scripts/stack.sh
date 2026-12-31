#!/usr/bin/env bash
# Starts and stops a local capture-fidelity stack: the service and the isolated
# Chromium it replays in, each in a container of its own, on a host-only network.
#
#   scripts/stack.sh build    build the service image
#   scripts/stack.sh up       start the service, then Chromium; wait until the service
#                             can reach Chromium
#   scripts/stack.sh down     stop both and remove the network
#   scripts/stack.sh status   show what is running
#
# Environment:
#   FIDELITY_CHROMIUM_IMAGE  (required for `up`) the Chromium image BrowserHive captures
#                            with: it serves CDP on port 9222 and passes
#                            CHROMIUM_EXTRA_ARGS to Chromium. A tag or a digest.
#   FIDELITY_WACZ_ORIGIN     (required for `up`) the one origin WACZ files may be
#                            fetched from, as http://host:port without a path. With
#                            FIDELITY_STORE_NETWORK, the store's name or address on
#                            that network. Without it, the service container is on the
#                            host-only network alone, so the store must be on the host,
#                            named by the network's gateway address (192.168.214.1 by
#                            default), and must listen there.
#   FIDELITY_TOKEN           (required for `up`) the token callers must send with
#                            POST /checks. Not printed.
#   FIDELITY_STORE_NETWORK   an existing container network the store is on. The service
#                            joins it as well as the host-only network; Chromium does
#                            not. Default: none
#   FIDELITY_IMAGE           the service image. Default: fidelity-service:dev
#   FIDELITY_STACK_SUBNET    the /24 of the host-only network. Default: 192.168.214.0/24
#   FIDELITY_CONTROL_PORT    the control listener, on the host's loopback. Default: 18500
#   FIDELITY_CONTAINER_CLI   the container command. Default: container (Apple Container)
#
# How the two find each other. Chromium's flags name the replay listener, and the
# service is told where Chromium's CDP is, so each needs the other's address before
# it starts. Nothing is published to the host for this: the two talk inside the
# network. A new network hands out addresses in order, so the service (started
# first) gets .2 and Chromium .3; the script checks that after starting them and
# gives up if it is not so. Only the control listener is published, on the host's
# loopback. CDP is not published at all.
#
# What keeps Chromium in: the flags and the managed policy (both printed by
# `node dist/main.js chromium …`, so build first), and no DNS resolver. The network is host-only: nothing beyond the
# host is reachable from it. The host itself is: a container on such a network can
# connect to anything the host listens for on every interface. Pages cannot (the
# flags send everything but the replay listener to a dead proxy), and the service
# checks that before each replay.
#
# With FIDELITY_STORE_NETWORK the service has a second interface, and whatever is on
# that network can reach the control listener. That is what the token is for
# (/healthz and /__version answer without it: they tell the versions only). The
# replay listener binds the host-only address alone, so it is not on that network.
# The service does not forward packets: Chromium gets no way out through it.
set -Eeuo pipefail

cli="${FIDELITY_CONTAINER_CLI:-container}"
image="${FIDELITY_IMAGE:-fidelity-service:dev}"
subnet="${FIDELITY_STACK_SUBNET:-192.168.214.0/24}"
control_port="${FIDELITY_CONTROL_PORT:-18500}"
replay_port=18513
network="fidelity-stack"
chromium="fidelity-stack-chromium"
service="fidelity-stack-service"
prefix="${subnet%.*}"
gateway="${prefix}.1"
service_address="${prefix}.2"
chromium_address="${prefix}.3"
here="$(cd "$(dirname "$0")/.." && pwd)"
policy_dir="${here}/.stack/policy"

need() {
  if [ -z "${!1:-}" ]; then
    echo "stack.sh: $1 is required for \`$2\`" >&2
    exit 2
  fi
}

# The container's address on the stack's network, read from `inspect`: the first
# IPv4 address that belongs to an entry naming this network. (Not the first address
# anywhere in the output: the container's environment holds addresses too.)
address_of() {
  "$cli" inspect "$1" | node -e '
    const network = process.argv[1];
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => {
      const found = [];
      const walk = (value) => {
        if (Array.isArray(value)) return value.forEach(walk);
        if (value === null || typeof value !== "object") return;
        if (value.network === network) {
          for (const field of Object.values(value)) {
            const match = typeof field === "string" && /^(\d+\.\d+\.\d+\.\d+)(\/\d+)?$/.exec(field);
            if (match) found.push(match[1]);
          }
        }
        Object.values(value).forEach(walk);
      };
      try {
        walk(JSON.parse(text));
      } catch {}
      // The gateway is listed too; the container is the other one.
      console.log(found.find((address) => !address.endsWith(".1")) ?? "");
    });
  ' "$network"
}

# Waits for the container's address and gives up unless it is the expected one.
expect_address() {
  local found=""
  for _ in $(seq 1 30); do
    found="$(address_of "$1" || true)"
    [ -n "$found" ] && break
    sleep 1
  done
  if [ "$found" != "$2" ]; then
    if exists "$1"; then
      echo "stack.sh: $1 has address '${found}', expected $2 (is the network new?)" >&2
    else
      # --rm took the container, and its log, away
      echo "stack.sh: $1 stopped right after it started; check the values passed to it" >&2
    fi
    return 1
  fi
}

build() {
  "$cli" build -t "$image" \
    --build-arg "GIT_TAG=$(git -C "$here" describe --tags --exact-match 2>/dev/null || true)" \
    --build-arg "GIT_REV=$(git -C "$here" rev-parse --short HEAD)" \
    "$here"
}

# Is a container of that name there (running or not)?
exists() {
  "$cli" ls -a 2>/dev/null | awk '{print $1}' | grep -qx "$1"
}

down() {
  "$cli" stop "$service" >/dev/null 2>&1 || true
  "$cli" stop "$chromium" >/dev/null 2>&1 || true
  # The containers remove themselves (--rm) a moment after they stop; the network
  # cannot be deleted before that.
  for _ in $(seq 1 20); do
    exists "$service" || exists "$chromium" || break
    sleep 1
  done
  if "$cli" network ls 2>/dev/null | awk '{print $1}' | grep -qx "$network"; then
    "$cli" network delete "$network" >/dev/null 2>&1 \
      || echo "stack.sh: could not delete the network ${network}" >&2
  fi
  rm -rf "${here}/.stack"
}

# `up` stopped half way: say where, show what the containers logged, and clean up.
failed() {
  echo "stack.sh: \`up\` failed while ${step}" >&2
  for name in "$service" "$chromium"; do
    if exists "$name"; then
      echo "--- log of ${name}" >&2
      "$cli" logs "$name" >&2 || true
    fi
  done
  down
}

up() {
  need FIDELITY_CHROMIUM_IMAGE up
  need FIDELITY_WACZ_ORIGIN up
  need FIDELITY_TOKEN up
  # The service refuses an origin with a path and stops at once; say so here instead.
  if ! printf '%s' "$FIDELITY_WACZ_ORIGIN" | grep -qE '^https?://[^/]+$'; then
    echo "stack.sh: FIDELITY_WACZ_ORIGIN must be http://host:port, without a path" >&2
    exit 2
  fi
  if [ ! -f "${here}/dist/main.js" ]; then
    echo "stack.sh: dist/main.js is missing; run \`pnpm run build\` first" >&2
    exit 2
  fi
  down
  step="preparing"
  trap failed ERR
  mkdir -p "$policy_dir"
  # The flags and the policy are printed by this checkout's build (the image is built
  # from the same checkout). Not by a throwaway container of the image: that would
  # take an address in the network, or run on another network.
  node "${here}/dist/main.js" chromium policy >"${policy_dir}/capture-fidelity.json"
  args="$(node "${here}/dist/main.js" chromium args --replay "${service_address}:${replay_port}")"

  step="creating the network"
  "$cli" network create --internal --subnet "$subnet" "$network" >/dev/null
  step="starting the service"
  # The store's network comes first: the first one gives the container its resolver
  # and its way to the store. The token goes by name, so it is not on a command line.
  networks=(--network "$network")
  if [ -n "${FIDELITY_STORE_NETWORK:-}" ]; then
    networks=(--network "$FIDELITY_STORE_NETWORK" "${networks[@]}")
  fi
  export FIDELITY_TOKEN
  "$cli" run -d --rm --name "$service" "${networks[@]}" -c 2 -m 2G \
    -p "127.0.0.1:${control_port}:18500" \
    -e FIDELITY_TOKEN \
    -e "FIDELITY_REPLAY_LISTEN=${service_address}" \
    -e "FIDELITY_CDP_URL=http://${chromium_address}:9222" \
    -e "FIDELITY_REPLAY=${service_address}:${replay_port}" \
    -e "FIDELITY_WACZ_ORIGIN=${FIDELITY_WACZ_ORIGIN}" \
    "$image" >/dev/null
  expect_address "$service" "$service_address"

  step="starting Chromium"
  "$cli" run -d --rm --name "$chromium" --network "$network" --no-dns -c 2 -m 2G \
    -v "${policy_dir}:/etc/chromium/policies/managed" \
    -e "CHROMIUM_EXTRA_ARGS=${args}" \
    "$FIDELITY_CHROMIUM_IMAGE" >/dev/null
  expect_address "$chromium" "$chromium_address"

  # Up means: the service answers, and it can reach Chromium (/__version then names
  # Chromium's version instead of null).
  step="waiting for the service to reach Chromium"
  for _ in $(seq 1 90); do
    if curl -fsS "http://127.0.0.1:${control_port}/__version" 2>/dev/null | grep -q '"chromium":"'; then
      trap - ERR
      echo "capture-fidelity is up: http://127.0.0.1:${control_port} (service at ${service_address}, Chromium at ${chromium_address})"
      return 0
    fi
    sleep 1
  done
  false
}

status() {
  "$cli" ls -a | grep -E "NAME|${network}" || true
  "$cli" network ls | grep -E "${network}" || true
}

case "${1:-}" in
  build) build ;;
  up) up ;;
  down) down ;;
  status) status ;;
  *)
    echo "usage: scripts/stack.sh build|up|down|status" >&2
    exit 2
    ;;
esac
