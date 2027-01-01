# capture-fidelity

Checks how faithfully an archived page replays, by comparing the replay with the screenshot taken at capture time. Part of Web Capture.

> [!NOTE]
> Work in progress. A fidelity check can be run by hand on WACZ files, or asked of the service
> over HTTP (both below). The service is not wired into capture-ledger yet.

Documentation: [English](https://uraitakahito.github.io/capture-fidelity/) ·
[日本語](https://uraitakahito.github.io/capture-fidelity/ja/).

## What a fidelity check does

For a WACZ written by BrowserHive, a fidelity check:

1. reads the screenshot BrowserHive took right after the page loaded, and how it was taken
   (viewport, device pixel ratio, how long it waited, which Chromium),
2. replays the page in the capture-player viewer, in a Chromium that cannot reach anything but
   the listener that serves the viewer and that one WACZ,
3. takes a screenshot of the replay the same way, and compares the two pixel by pixel, leaving
   out regions that move on their own (video, canvas, running animations).

The result is one of:

| Result       | In `report.json` | Meaning                                                                                                                                               |
| ------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same         | `same`           | The replay matches the screenshot taken at capture time.                                                                                              |
| Differs      | `differs`        | The replay does not match, or the viewer could not find the page in the archive.                                                                      |
| Undetermined | `undetermined`   | The two cannot be compared: there is no screenshot from capture time, the Chromium version differs, the replay failed, or too much of the page moves. |

A WACZ with no screenshot from capture time, a different Chromium version, or no record of how the
capture waited is not replayed at all.

A result describes what one replay showed, or two when the first one Differs: only a page that
Differs both times is reported as Differs. The viewer does not show every page the same way each
time: a page that loads parts with a synchronous XMLHttpRequest, for example, may show them on one
visit and not on the next, and the result follows what was shown.

## Running a fidelity check

The Chromium that replays must be isolated, because a replayed page runs scripts written by
someone else. capture-fidelity does not start Chromium; it connects to one over CDP and refuses
to replay unless that Chromium is isolated. Four things make it so:

- the command-line flags printed by `node dist/main.js chromium args --replay <host:port>`,
- the managed policy printed by `node dist/main.js chromium policy`, saved as a JSON file in
  Chromium's managed policy directory (`/etc/chromium/policies/managed/` for Debian's Chromium).
  The flags alone do not stop WebRTC from sending UDP,
- a network from which Chromium reaches nothing beyond the machine it runs on (a host-only
  network, or one shared only with the service). Such a network does not hide the host itself:
  a container on it can still connect to whatever the host listens for on every interface. The
  flags are what keep pages away from those,
- no DNS resolver for Chromium (with Apple Container, `container run --no-dns`). A host-only
  network may still hand out a resolver that forwards names to the outside.

capture-fidelity checks the first two before every run of `check` (it cannot see the network or
the resolver from where it stands).

`<host:port>` is the address the replay listener binds to, as Chromium sees it.

```sh
pnpm run build
pnpm run viewer:fetch
node dist/main.js check a.wacz b.wacz --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 --out out
```

This prints one line per WACZ and writes `out/index.html`, with `report.json` and the pictures
(capture time, replay, difference) for each WACZ. `--tolerance`, `--max-different` and
`--min-compared` set the thresholds (below). A file that cannot be read is skipped, and the command then
exits with 1; the report still covers the rest.

## Running the service

`node dist/main.js serve` waits for requests to check one WACZ at a time. It needs the same
isolated Chromium as `check`, and connects to it anew for every request, checking the isolation
each time.

```sh
node dist/main.js serve --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 \
  --wacz-origin http://store.example:8333
```

| Option               | Environment variable        | Default            | Meaning                                                                                                                                                                                  |
| -------------------- | --------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--cdp`              | `FIDELITY_CDP_URL`          | (required)         | Chromium's CDP endpoint.                                                                                                                                                                 |
| `--replay`           | `FIDELITY_REPLAY`           | (required)         | `host:port` of the replay listener, as Chromium sees it.                                                                                                                                 |
| `--replay-listen`    | `FIDELITY_REPLAY_LISTEN`    | host of `--replay` | The local address the replay listener binds to, when it differs (a published port, for example).                                                                                         |
| `--self`             | `FIDELITY_SELF`             | chosen             | This service's own address as Chromium sees it, where the isolation check places its probes. Chosen from the local interfaces (the one in the same subnet as `--replay`) when not given. |
| `--control`          | `FIDELITY_CONTROL`          | `127.0.0.1:18500`  | `host:port` the control listener binds to.                                                                                                                                               |
| `--wacz-origin`      | `FIDELITY_WACZ_ORIGIN`      | (required)         | The one origin (`http://host:port`) WACZ files may be fetched from.                                                                                                                      |
| `--max-wacz-bytes`   | `FIDELITY_MAX_WACZ_BYTES`   | 268435456          | Largest WACZ accepted.                                                                                                                                                                   |
| `--fetch-timeout-ms` | `FIDELITY_FETCH_TIMEOUT_MS` | 30000              | Time allowed for fetching the WACZ.                                                                                                                                                      |

`FIDELITY_TOKEN` (required, 32 characters or more) is the token callers send with `POST /checks`. It has no option, since
options show up in the process list. An environment variable that is set but empty counts as not
set.

The service holds no keys. The caller passes a URL the service can fetch as it is (a presigned
URL); the service never logs it and never returns it.

### The control listener

| Request          | Answer                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`   | `{"status":"ok"}`                                                                                                                |
| `GET /__version` | Its own version, the fidelity version (viewer tag and judge version), the thresholds, and the Chromium it can reach (or `null`). |
| `POST /checks`   | Checks one WACZ. One at a time.                                                                                                  |

`POST /checks` needs the header `authorization: Bearer <FIDELITY_TOKEN>`. It takes `{"waczUrl": "…", "attemptId": "…", "version": {"viewer": "v0.15.0", "judge": 5}}`.
`version` is what the caller read from `/__version`; if it no longer matches, the request is
refused, so a result is never recorded under the wrong version.

A result comes back as `200` with the verdict, the numbers, the result of each replay
(`attempts`; a page that Differs is replayed twice, and a replay that ran late is done over,
up to four replays in all), the requests that failed in the
replay (URLs without their query), where the screenshot from capture time lies in the WACZ
(offset and length), and the pictures the verdict needs as base64 WebP (`replayed`, and `diff`
unless the verdict is Same; none at all when there was no screenshot to compare with).

Anything else is an error, `{"error": "<word>"}`, and never contains a URL:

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

If the caller closes the connection, the check is abandoned.

Neither the control listener nor Chromium's CDP endpoint may be reachable from the pages being
replayed. Before each check the service confirms, from inside Chromium, that they are not. It
also closes any browser context a previous connection left behind: the Chromium is assumed to
belong to this service alone.

### The image and a local stack

The `Dockerfile` builds the service together with the pinned viewer (and the viewer's licence
text and source pointer; see [NOTICE.md](NOTICE.md)). It does not contain Chromium.

`scripts/stack.sh` runs the service and an isolated Chromium side by side on a host-only network,
with Apple Container:

```sh
pnpm run build                # stack.sh prints Chromium's flags and policy with it
scripts/stack.sh build        # builds the image fidelity-service:dev
FIDELITY_CHROMIUM_IMAGE=<the Chromium image BrowserHive captures with> \
FIDELITY_WACZ_ORIGIN=http://192.168.214.1:8333 \
FIDELITY_TOKEN="$(openssl rand -hex 32)" \
  scripts/stack.sh up         # the control listener is then at http://127.0.0.1:18500
scripts/stack.sh down
```

As above, the service container is on the host-only network and nowhere else, so the store it
fetches WACZ files from has to be on the host: `FIDELITY_WACZ_ORIGIN` names it by the network's
gateway address (`192.168.214.1` unless `FIDELITY_STACK_SUBNET` says otherwise), and the store has
to listen there. When the store runs in a container, set `FIDELITY_STORE_NETWORK` to its network
and name the store as it is known there: the service then joins that network too, and Chromium
does not.

Use the very Chromium image the captures were made with: a check is Undetermined when the
Chromium versions differ. Nothing but the control listener is published to the host, and that
only on its loopback. The script's header explains how the two containers find each other.

## Thresholds

`check` takes the thresholds as options. The service always uses the defaults; they are part of
the judge version.

| Option            | Default | Meaning                                                                                                                          |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `--tolerance`     | 64      | Two pixels differ when their red, green and blue values differ by more than this in total (0–765).                               |
| `--max-different` | 0.0003  | Differs when more than this share of the compared pixels differ (0.03%).                                                         |
| `--min-compared`  | 0.5     | Undetermined when less than this share of the viewport is left to compare, once the regions that move on their own are left out. |

The defaults were set on 33 captures labelled by eye and then counted on 29 others. Of those 29:

| What the pair looked like                                                         | Captures | Reported as             |
| --------------------------------------------------------------------------------- | -------- | ----------------------- |
| The replay was broken                                                             | 2        | Differs 2               |
| The same                                                                          | 16       | Same 15, Undetermined 1 |
| Only content that changes by itself differed (a video frame, a carousel)          | 9        | Undetermined 9          |
| The screenshot from capture time was the incomplete one (the replay was complete) | 2        | Same 2                  |

All 10 Undetermined were pages that are mostly video or animation. The sample is small: it says
the defaults are a reasonable start, not what the error rates are.

A tolerance of 0 is too strict for pages with video: lossy screenshots of the still parts of such
a page differ slightly from one take to the next. Still pages, on the other hand, usually replay
without a single differing pixel.

## Development

Node 26 and pnpm (the version in `package.json`).

```sh
pnpm install
pnpm run check          # types, lint, format, tests, build
pnpm run viewer:fetch   # download the pinned capture-player viewer into viewer/
```

The viewer is pinned in `viewer.lock.json` by tag, commit and SHA-256. To move the pin, run
`pnpm run viewer:update -- vX.Y.Z` and update the version in [NOTICE.md](NOTICE.md).

### End-to-end tests

`pnpm run test:e2e` replays the archives in [test/fixtures](test/fixtures/README.md) in real
Chromiums. It checks the results, that an isolated Chromium lets nothing out (and that a Chromium
started without the flags, without the loopback rule or without the policy is refused), that one
replay leaves nothing behind for the next, and that the service answers over HTTP — including
that it refuses a Chromium whose pages can reach the control listener.

It starts five throwaway Chromium containers on a host-only network and removes them afterwards.
One of them runs without the protections, as the contrast, and may look names up: a sixth container
is a small resolver that answers the two names the tests use and forwards nothing.
It needs:

- `pnpm run viewer:fetch` first,
- a container runtime that can create a host-only network (written for Apple Container's
  `container network create --internal`; `FIDELITY_E2E_CONTAINER_CLI` names the command),
- `FIDELITY_E2E_CHROMIUM_IMAGE`: a Chromium image that serves CDP on port 9222 and passes
  `CHROMIUM_EXTRA_ARGS` to Chromium,
- a Node.js 26 image for the resolver (`FIDELITY_E2E_NODE_IMAGE`, by default
  `docker.io/library/node:26-alpine`).

These tests are not part of `pnpm run check` and do not run in CI.

### Documentation site

`docs-site/` holds the documentation as a site, in English and Japanese (an npm project of its
own). `npm ci --prefix docs-site` once, then `pnpm run site:check` builds it and checks that every
page exists in both languages, that links stay inside the site, and that Japanese pages link to
Japanese pages. The `docs` workflow publishes it from version tags.

Publishing needs two repository settings: GitHub Pages with "GitHub Actions" as its source, and,
on the `github-pages` environment, a deployment rule that allows `v*` tags (a new repository
allows only the `main` branch, and a deployment from a tag is then refused).

### Releasing

The version is the `version` in `package.json`; the tag is that version with a `v` in front.

1. In a pull request, set `version` in `package.json` to `X.Y.Z` (with the last change of the
   release, or on its own).
2. After it is merged, check the version on `main` (`node -p "require('./package.json').version"`),
   then tag the merge commit with an annotated tag and push it:
   `git tag -a vX.Y.Z -m "vX.Y.Z — summary"`.
3. The `Release` workflow checks that the tag matches `package.json` and is annotated, runs
   `pnpm run check`, and creates the GitHub release from the tag's message. The `docs` workflow
   publishes the documentation site from the same tag.

A tag that has been pushed is not moved. To fix a release, release the next version.

## Related Projects

- [capture-player](https://github.com/uraitakahito/capture-player) — the viewer capture-fidelity replays archives with.
- [capture-ledger](https://github.com/uraitakahito/capture-ledger) — records what was captured.

## License

[Unlicense](LICENSE). The viewer it downloads is AGPL-3.0-or-later and is not part of this
repository; see [NOTICE.md](NOTICE.md).
