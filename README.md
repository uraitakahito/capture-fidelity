# capture-fidelity

Checks how faithfully an archived page replays, by comparing the replay with the screenshot taken at capture time. Part of Web Capture.

> [!NOTE]
> Work in progress. A fidelity check can be run by hand on one or more WACZ files (below). The
> thresholds that separate Same from Differs are provisional, and there is no service yet.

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

A WACZ with no screenshot from capture time, a different Chromium version or no record of how the
capture waited is not replayed at all.

## Running a fidelity check

The Chromium that replays must be isolated, because a replayed page runs scripts written by
someone else. capture-fidelity does not start Chromium; it connects to one over CDP and refuses
to replay unless that Chromium is isolated. Three things make it so:

- the command-line flags printed by `node dist/main.js chromium args --replay <host:port>`,
- the managed policy printed by `node dist/main.js chromium policy`, saved as a JSON file in
  Chromium's managed policy directory (`/etc/chromium/policies/managed/` for Debian's Chromium).
  The flags alone do not stop WebRTC from sending UDP,
- a network from which Chromium reaches only the host that runs capture-fidelity.

`<host:port>` is the address the replay listener binds to, as Chromium sees it.

```sh
pnpm run build
pnpm run viewer:fetch
node dist/main.js check a.wacz b.wacz --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 --out out
```

This prints one line per WACZ and writes `out/index.html`, with `report.json` and the pictures
(capture time, replay, difference) for each WACZ. `--tolerance`, `--max-different` and
`--min-compared` set the thresholds. A file that cannot be read is skipped, and the command then
exits with 1; the report still covers the rest.

## Development

Node 26 and pnpm (the version in `package.json`).

```sh
pnpm install
pnpm run check          # types, lint, format, tests, build
pnpm run viewer:fetch   # download the pinned capture-player viewer into viewer/
```

The viewer is pinned in `viewer.lock.json` by tag, commit and SHA-256. To move the pin, run
`pnpm run viewer:update -- vX.Y.Z` and update the version in [NOTICE.md](NOTICE.md).

## Related Projects

- [capture-player](https://github.com/uraitakahito/capture-player) — the viewer capture-fidelity replays archives with.
- [capture-ledger](https://github.com/uraitakahito/capture-ledger) — records what was captured.

## License

[Unlicense](LICENSE). The viewer it downloads is AGPL-3.0-or-later and is not part of this
repository; see [NOTICE.md](NOTICE.md).
