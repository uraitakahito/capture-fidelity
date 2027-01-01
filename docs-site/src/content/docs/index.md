---
title: capture-fidelity
description: Checks how faithfully an archived page replays, by comparing the replay with the screenshot taken at capture time.
---

capture-fidelity checks how faithfully an archived page replays. It replays a WACZ (Web Archive
Collection Zipped: one ZIP file that holds an archived page), compares the replay with the
screenshot taken at capture time, and reports Same, Differs or Undetermined. That is a fidelity
check. capture-fidelity is part of Web Capture.

## What a fidelity check does

For a WACZ written by BrowserHive (the part of Web Capture that captures pages), a fidelity check:

1. reads the screenshot BrowserHive took right after the page loaded, and how it was taken
   (viewport, device pixel ratio, how long it waited, which Chromium),
2. replays the page in the [capture-player](https://github.com/uraitakahito/capture-player)
   viewer, in a Chromium that cannot reach anything but the listener that serves the viewer and
   that one WACZ,
3. takes a screenshot of the replay the same way, and compares the two pixel by pixel, leaving
   out regions that move on their own (video, canvas, running animations).

## The three results

| Result       | In `report.json` | Meaning                                                                                                                                                                    |
| ------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same         | `same`           | The replay matches the screenshot taken at capture time.                                                                                                                   |
| Differs      | `differs`        | The replay does not match, or the viewer could not find the page in the archive.                                                                                           |
| Undetermined | `undetermined`   | The two cannot be compared: there is no screenshot from capture time, the Chromium version differs, the replay failed or kept running late, or too much of the page moves. |

Where the lines between the three are drawn is on the [Thresholds](/thresholds/) page.

A result describes what one replay showed, or two when the first one Differs
([why](/thresholds/#differs-takes-two-replays)). Replays that ran late
[do not count](/thresholds/#a-replay-that-ran-late-does-not-count). The viewer does not show every page the same way
each time: a page that loads parts with a synchronous XMLHttpRequest, for example, may show them on
one visit and not on the next, and the result follows what was shown.

## What is not compared

A WACZ is not replayed at all, and the result is Undetermined, when:

- it has no screenshot from capture time,
- the Chromium that would replay it is a different version from the one that captured it, or
- it has no record of how the capture waited.

## Where to go next

- **[Checking by command](/check/)** — run a fidelity check by hand on WACZ files.
- **[The service](/service/)** — ask for a fidelity check over HTTP, one WACZ at a time.
- **[Isolation](/isolation/)** — the Chromium that replays must not reach the outside; how that
  is done and checked.
- **[Thresholds](/thresholds/)** — the three thresholds, their defaults, and where the defaults
  come from.
- **[Development](/development/)** — checks, end-to-end tests, the viewer pin, releasing.

## Related projects

- [capture-player](https://github.com/uraitakahito/capture-player) — the viewer capture-fidelity
  replays archives with.
- [capture-ledger](https://github.com/uraitakahito/capture-ledger) — records what was captured.

## License

[Unlicense](https://github.com/uraitakahito/capture-fidelity/blob/main/LICENSE). The viewer it
downloads is AGPL-3.0-or-later and is not part of the repository; see
[NOTICE.md](https://github.com/uraitakahito/capture-fidelity/blob/main/NOTICE.md).
