---
title: Checking by command
description: Run a fidelity check by hand on one or more WACZ files, and read what it prints and writes.
---

`check` runs a fidelity check on one or more WACZ files (WACZ: Web Archive Collection Zipped, one
ZIP file that holds an archived page) and writes a report.

## Before running it

- **An isolated Chromium.** A replayed page runs scripts written by someone else, so the Chromium
  that replays must not reach the outside. capture-fidelity does not start Chromium; it connects
  to one over CDP (Chrome DevTools Protocol) and refuses to replay unless that Chromium is
  isolated. How to start one is on the [Isolation](/isolation/) page.
- **The build and the viewer.**

  ```sh
  pnpm run build
  pnpm run viewer:fetch
  ```

## Running it

```sh
node dist/main.js check a.wacz b.wacz --cdp http://127.0.0.1:9222 --replay 192.0.2.1:18513 --out out
```

| Option     | Meaning                                                        |
| ---------- | -------------------------------------------------------------- |
| `--cdp`    | Chromium's CDP endpoint.                                       |
| `--replay` | `host:port` the replay listener binds to, as Chromium sees it. |
| `--out`    | The folder the report is written to.                           |

`--tolerance`, `--max-different` and `--min-compared` set the thresholds; see
[Thresholds](/thresholds/).

Before every run, `check` confirms that the Chromium is isolated. If it is not, nothing is
replayed.

## What it gives back

- **One line per WACZ**, printed.
- **`out/index.html`**, the report for the whole run.
- **For each WACZ, `report.json` and the pictures**: the screenshot from capture time, the
  screenshot of the replay, and the difference between the two.

The result in `report.json` is `same`, `differs` or `undetermined`; what each means is on the
[Overview](/) page. `attempts` holds the result of each replay: a page that Differs is
[replayed twice](/thresholds/#differs-takes-two-replays), and a replay that ran late is
[done over](/thresholds/#a-replay-that-ran-late-does-not-count).

## Exit status

| Status | Meaning                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------- |
| 0      | The run finished. This does not depend on the results: a run in which every WACZ Differs is still 0. |
| 1      | Refused, with the reason printed. Also when a WACZ could not be read.                                |
| 2      | The command line was wrong.                                                                          |

A file that cannot be read is skipped, and the command then exits with 1; the report still covers
the rest.
