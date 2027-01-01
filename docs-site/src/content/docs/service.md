---
title: The service
description: Run capture-fidelity as a service that checks one WACZ per request — options, the two listeners, POST /checks, errors, the image and a local stack.
---

`node dist/main.js serve` waits for requests to check one WACZ (Web Archive Collection Zipped: one
ZIP file that holds an archived page) at a time. It needs the same isolated Chromium as
[`check`](/check/), and connects to it anew for every request, checking the
[isolation](/isolation/) each time.

```sh
node dist/main.js serve --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 \
  --wacz-origin http://store.example:8333
```

## Options and environment variables

Every option can be given as an environment variable instead.

| Option               | Environment variable        | Default            | Meaning                                                                                                                                                                                  |
| -------------------- | --------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--cdp`              | `FIDELITY_CDP_URL`          | (required)         | Chromium's CDP (Chrome DevTools Protocol) endpoint.                                                                                                                                      |
| `--replay`           | `FIDELITY_REPLAY`           | (required)         | `host:port` of the replay listener, as Chromium sees it.                                                                                                                                 |
| `--replay-listen`    | `FIDELITY_REPLAY_LISTEN`    | host of `--replay` | The local address the replay listener binds to, when it differs (a published port, for example).                                                                                         |
| `--self`             | `FIDELITY_SELF`             | chosen             | This service's own address as Chromium sees it, where the isolation check places its probes. Chosen from the local interfaces (the one in the same subnet as `--replay`) when not given. |
| `--control`          | `FIDELITY_CONTROL`          | `127.0.0.1:18500`  | `host:port` the control listener binds to.                                                                                                                                               |
| `--wacz-origin`      | `FIDELITY_WACZ_ORIGIN`      | (required)         | The one origin (`http://host:port`) WACZ files may be fetched from.                                                                                                                      |
| `--max-wacz-bytes`   | `FIDELITY_MAX_WACZ_BYTES`   | 268435456          | Largest WACZ accepted.                                                                                                                                                                   |
| `--fetch-timeout-ms` | `FIDELITY_FETCH_TIMEOUT_MS` | 30000              | Time allowed for fetching the WACZ.                                                                                                                                                      |

`FIDELITY_TOKEN` (required, 32 characters or more) is the token callers send with `POST /checks`. It has no option, since
options show up in the process list.

An environment variable that is set but empty counts as not set.

The service holds no keys. The caller passes a URL the service can fetch as it is (a presigned
URL); the service never logs it and never returns it.

## The two listeners

- **The replay listener** serves the viewer and the WACZ being checked to Chromium. `--replay` is
  its address as Chromium sees it; `--replay-listen` is the local address it binds to, when that
  differs.
- **The control listener** takes the requests. `--control` is the address it binds to.

Neither the control listener nor Chromium's CDP endpoint may be reachable from the pages being
replayed. Before each check the service confirms, from inside Chromium, that they are not. It
also closes any browser context a previous connection left behind: the Chromium is assumed to
belong to this service alone.

The control listener answers three requests:

| Request          | Answer                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`   | `{"status":"ok"}`                                                                                                                |
| `GET /__version` | Its own version, the fidelity version (viewer tag and judge version), the thresholds, and the Chromium it can reach (or `null`). |
| `POST /checks`   | Checks one WACZ. One at a time.                                                                                                  |

## `POST /checks`

### The request

```http
POST /checks
authorization: Bearer <FIDELITY_TOKEN>
content-type: application/json
```

```json
{ "waczUrl": "…", "attemptId": "…", "version": { "viewer": "v0.15.0", "judge": 5 } }
```

`version` is what the caller read from `/__version`; if it no longer matches, the request is
refused, so a result is never recorded under the wrong version.

The token turns away requests that do not come from the caller. Pages being replayed cannot reach
the control listener at all, but whatever shares a network with the service can. `GET /healthz` and
`GET /__version` answer without a token, so whatever shares that network can read the versions.

### The answer

A result comes back as `200` with:

- the verdict (Same, Differs or Undetermined),
- the numbers,
- `attempts`, the result of each replay (a page that Differs is
  [replayed twice](/thresholds/#differs-takes-two-replays), and a replay that ran late is
  [done over](/thresholds/#a-replay-that-ran-late-does-not-count)),
- the requests that failed in the replay (URLs without their query),
- where the screenshot from capture time lies in the WACZ (offset and length),
- the pictures the verdict needs, as base64 WebP: `replayed`, and `diff` unless the verdict is
  Same. None at all when there was no screenshot to compare with.

If the caller closes the connection, the check is abandoned.

### Errors

Anything else is an error, `{"error": "<word>"}`, and never contains a URL.

| Status | `error`                                                                  | Worth retrying?                         |
| ------ | ------------------------------------------------------------------------ | --------------------------------------- |
| 400    | `bad-request`, `url-not-allowed`                                         | No.                                     |
| 401    | `unauthorized`                                                           | No; the token is missing or wrong.      |
| 409    | `version-mismatch` (the answer carries the current `version`)            | No; read `/__version` again.            |
| 422    | `wacz-unreadable`, `wacz-too-large`, `wacz-redirected`, `wacz-not-found` | No.                                     |
| 429    | `busy`                                                                   | Yes, a little later.                    |
| 500    | `internal`                                                               | Unknown; it is a bug in the service.    |
| 502    | `wacz-forbidden`, `wacz-unreachable`, `wacz-timeout`                     | Yes; `wacz-forbidden` with a fresh URL. |
| 503    | `chromium-unavailable`, `not-isolated`, `replay-unreachable`             | Yes, once it is fixed.                  |

## `GET /__version`

The answer carries the service's own version, the fidelity version, the thresholds, and the
Chromium it can reach (or `null`).

The fidelity version is the pair of the viewer tag and the judge version. A caller reads it here
and sends it back with every `POST /checks`. The service always uses the default
[thresholds](/thresholds/); they are part of the judge version.

## The container image

The repository's `Dockerfile` builds the image of the service. Its entry point is
`node dist/main.js`, and it runs `serve` unless told otherwise.

- **It carries the viewer.** The capture-player viewer (AGPL-3.0-or-later) is fetched at build
  time from capture-player's release and checked against `viewer.lock.json`. The image also
  carries the viewer's licence text and the pointer to its source, and the repository's
  `NOTICE.md`.
- **It carries the notices of the image library.** The prebuilt libvips that the image library
  loads is LGPL-3.0-or-later. The image keeps the list of what it contains and their versions,
  and the texts of the LGPL-3.0 and the GPL-3.0 (`licenses/`); `NOTICE.md` says where its source
  is. The build fails if any of these is missing.
- **It does not carry Chromium.** The service connects to an isolated Chromium that runs in a
  container of its own.
- **Build arguments.** `GIT_TAG` and `GIT_REV` are what `GET /__version` reports as `tag` and
  `revision`.
- **Listeners.** Inside the container both listeners bind every interface
  (`FIDELITY_CONTROL=0.0.0.0:18500`, `FIDELITY_REPLAY_LISTEN=0.0.0.0`): who can reach them is
  decided by how the ports are published.
- **No default** for `FIDELITY_REPLAY`, `FIDELITY_CDP_URL`, `FIDELITY_WACZ_ORIGIN` and
  `FIDELITY_TOKEN`; whoever starts the container sets them.

## A local stack

`scripts/stack.sh` starts and stops a local stack: the service and the isolated Chromium it
replays in, each in a container of its own, on a host-only network.

```sh
export FIDELITY_CHROMIUM_IMAGE=…   # the Chromium image BrowserHive captures with
export FIDELITY_WACZ_ORIGIN=http://192.168.214.1:8333
export FIDELITY_TOKEN="$(openssl rand -hex 32)"
pnpm run build                     # stack.sh prints Chromium's flags and policy with it
scripts/stack.sh build
scripts/stack.sh up
curl http://127.0.0.1:18500/healthz
scripts/stack.sh down
```

| Command                   | What it does                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `scripts/stack.sh build`  | Builds the service image.                                                          |
| `scripts/stack.sh up`     | Starts the service, then Chromium, and waits until the service can reach Chromium. |
| `scripts/stack.sh down`   | Stops both and removes the network.                                                |
| `scripts/stack.sh status` | Shows what is running.                                                             |

| Environment variable      | Default                | Meaning                                                                                                                                                                                                                                                                               |
| ------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIDELITY_CHROMIUM_IMAGE` | (required for `up`)    | The Chromium image BrowserHive captures with: it serves CDP on port 9222 and passes `CHROMIUM_EXTRA_ARGS` to Chromium. A tag or a digest.                                                                                                                                             |
| `FIDELITY_WACZ_ORIGIN`    | (required for `up`)    | The one origin WACZ files may be fetched from, as `http://host:port`. With `FIDELITY_STORE_NETWORK`, the store as it is known on that network. Without it, the store must be on the host, named by the network's gateway address (`192.168.214.1` by default), and must listen there. |
| `FIDELITY_TOKEN`          | (required for `up`)    | The token callers must send with `POST /checks`.                                                                                                                                                                                                                                      |
| `FIDELITY_STORE_NETWORK`  | (none)                 | An existing container network the store is on. The service joins it as well as the host-only network; Chromium does not.                                                                                                                                                              |
| `FIDELITY_IMAGE`          | `fidelity-service:dev` | The service image.                                                                                                                                                                                                                                                                    |
| `FIDELITY_STACK_SUBNET`   | `192.168.214.0/24`     | The /24 of the host-only network.                                                                                                                                                                                                                                                     |
| `FIDELITY_CONTROL_PORT`   | `18500`                | The port of the control listener, on the host's loopback.                                                                                                                                                                                                                             |
| `FIDELITY_CONTAINER_CLI`  | `container`            | The container command (Apple Container by default).                                                                                                                                                                                                                                   |

How the two find each other: Chromium's flags name the replay listener, and the service is told
where Chromium's CDP is, so each needs the other's address before it starts. Nothing is published
to the host for this; the two talk inside the network. A new network hands out addresses in
order, so the service (started first) gets `.2` and Chromium `.3`; the script checks that after
starting them and gives up if it is not so. Only the control listener is published, on the host's
loopback. CDP is not published at all.

With `FIDELITY_STORE_NETWORK` the service has a second interface, and whatever is on that network
can reach the control listener: the token is what turns it away. The replay listener binds the
host-only address alone. The service does not forward packets, so Chromium gets no way out through
it.

What keeps Chromium in: the flags and the managed policy (both printed by
`node dist/main.js chromium …`, which is why `pnpm run build` comes first), a host-only network,
and no DNS (Domain Name System) resolver. Use the very Chromium image the captures were made
with: a check is Undetermined when the Chromium versions differ. The
[Isolation](/isolation/) page explains each.
