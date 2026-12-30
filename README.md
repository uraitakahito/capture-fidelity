# capture-fidelity

Checks how faithfully an archived page replays, by comparing the replay with the screenshot taken at capture time. Part of Web Capture.

> [!NOTE]
> Work in progress. So far this repository holds the project skeleton, the code that downloads
> the viewer it will replay archives with, the code that reads a WACZ file (what was captured, and
> the screenshot taken at capture time), the code that compares the pixels of two screenshots, the
> HTTP listener that hands the viewer and one archive to the browser, and the code that drives an
> isolated Chromium to replay an archive and take its screenshot. No command runs a check end to
> end yet.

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
