---
title: Thresholds
description: The three thresholds that separate Same, Differs and Undetermined, their defaults, and the captures the defaults were set on.
---

Three thresholds decide whether a fidelity check reports Same, Differs or Undetermined.

## The three thresholds

| Option            | Default | Meaning                                                                                                                          |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `--tolerance`     | 64      | Two pixels differ when their red, green and blue values differ by more than this in total (0–765).                               |
| `--max-different` | 0.0003  | Differs when more than this share of the compared pixels differ (0.03%).                                                         |
| `--min-compared`  | 0.5     | Undetermined when less than this share of the viewport is left to compare, once the regions that move on their own are left out. |

[`check`](/check/) takes the thresholds as options. [The service](/service/) always uses the
defaults; they are part of the judge version.

## The order in which they apply

Once a page has been replayed and the two screenshots compared:

1. If the viewer could not find the page in the archive, the result is Differs, whatever the
   pictures show.
2. Otherwise, if less than `--min-compared` of the viewport was compared, the result is
   Undetermined, even when no compared pixel differs: that the compared part matches says nothing
   about the part left out.
3. Otherwise, if more than `--max-different` of the compared pixels differ, the result is Differs.
4. Otherwise the result is Same.

## Differs takes two replays

When a replay comes out as Differs, the page is replayed once more:

- If the second replay is not Differs, its result is the answer: Same, or Undetermined (also when
  the second replay failed).
- If both are Differs, the answer is the one with fewer differing pixels. A page the viewer could
  not find counts as the larger difference.

A page that changes its pictures by itself can differ in one replay without being broken. Two
replays make that rarer, but do not rule it out. In return, a page that breaks only now and then is
less likely to be reported as Differs; the result of each replay is kept in `attempts`, in
`report.json` and in [the service's answer](/service/).

## A replay that ran late does not count

A replay waits no longer than the longest wait recorded at capture time. When the page or the
machine is busy, the wait can still end late, and a page that changes its pictures by itself then
shows the next one. A replay whose wait ended more than 0.3 seconds late is not counted, whatever it
showed, and the page is replayed again.

At most four replays are made, counting the late ones. If they do not settle the result, it is
Undetermined, with the reason `replay-late`. That can also happen to a page that is broken, or that
the viewer could not find: look at `attempts`, where the replays that were not counted have `late`
set to `true`.

## Where the defaults come from

The defaults were set on 33 captures labelled by eye and then counted on 29 others. Of those 29:

| What the pair looked like                                                         | Captures | Reported as             |
| --------------------------------------------------------------------------------- | -------- | ----------------------- |
| The replay was broken                                                             | 2        | Differs 2               |
| The same                                                                          | 16       | Same 15, Undetermined 1 |
| Only content that changes by itself differed (a video frame, a carousel)          | 9        | Undetermined 9          |
| The screenshot from capture time was the incomplete one (the replay was complete) | 2        | Same 2                  |

All 10 Undetermined were pages that are mostly video or animation.

A tolerance of 0 is too strict for pages with video: lossy screenshots of the still parts of such
a page differ slightly from one take to the next. Still pages, on the other hand, usually replay
without a single differing pixel.

## The sample is small

The sample is small: it says the defaults are a reasonable start, not what the error rates are.
