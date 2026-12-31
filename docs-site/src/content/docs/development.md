---
title: Development
description: Checks, end-to-end tests in real Chromiums, moving the viewer pin, building this site, and releasing.
---

Node 26 and pnpm (the version in `package.json`).

```sh
pnpm install
pnpm run check          # types, lint, format, tests, build
pnpm run viewer:fetch   # download the pinned capture-player viewer into viewer/
```

## The viewer pin

The viewer is not part of the repository. `pnpm run viewer:fetch` downloads it from
[capture-player](https://github.com/uraitakahito/capture-player)'s release into `viewer/` (which
git ignores), and refuses anything that does not match `viewer.lock.json`.

The viewer is pinned in `viewer.lock.json` by tag, commit and SHA-256. To move the pin, run
`pnpm run viewer:update -- vX.Y.Z` and update the version in
[NOTICE.md](https://github.com/uraitakahito/capture-fidelity/blob/main/NOTICE.md).

## End-to-end tests

`pnpm run test:e2e` replays the archives in
[test/fixtures](https://github.com/uraitakahito/capture-fidelity/blob/main/test/fixtures/README.md)
in real Chromiums. It checks the results, that an isolated Chromium lets nothing out (and that a
Chromium started without the flags, without the loopback rule or without the policy is refused),
that one replay leaves nothing behind for the next, and that the service answers over HTTP —
including that it refuses a Chromium whose pages can reach the control listener.

It starts five throwaway Chromium containers on a host-only network and removes them afterwards.
One of them runs without the protections, as the contrast, and may look names up: a sixth container
is a small resolver that answers the two names the tests use and forwards nothing.
It needs:

- `pnpm run viewer:fetch` first,
- a container runtime that can create a host-only network (written for Apple Container's
  `container network create --internal`; `FIDELITY_E2E_CONTAINER_CLI` names the command),
- `FIDELITY_E2E_CHROMIUM_IMAGE`: a Chromium image that serves CDP (Chrome DevTools Protocol) on
  port 9222 and passes `CHROMIUM_EXTRA_ARGS` to Chromium,
- a Node.js 26 image for the resolver (`FIDELITY_E2E_NODE_IMAGE`, by default
  `docker.io/library/node:26-alpine`).

These tests are not part of `pnpm run check` and do not run in CI.

Everything in `test/fixtures` is synthetic: the pages were written for capture-fidelity and are
not copies of any real site.

## This site

The documentation is an npm project of its own in `docs-site/`.

```sh
npm ci --prefix docs-site  # once per checkout
pnpm run site:build        # build the site into docs-site/dist
pnpm run site:check        # build, then check both languages exist and links stay in them
```

Pages live in `docs-site/src/content/docs/` (English) and `docs-site/src/content/docs/ja/`
(Japanese), under the same file name. A Japanese page that is missing falls back to English
without a word, so `site:check` fails when a page exists in only one of the two. It also fails when a link in
the text of a page leads outside the site, or from a Japanese page to an English one.

## Releasing

The version is the `version` in `package.json`; the tag is that version with a `v` in front.

1. In a pull request, set `version` in `package.json` to `X.Y.Z` (with the last change of the
   release, or on its own).
2. After it is merged, check the version on `main` (`node -p "require('./package.json').version"`),
   then tag the merge commit with an annotated tag and push it:
   `git tag -a vX.Y.Z -m "vX.Y.Z — summary"`.
3. The `Release` workflow checks that the tag matches `package.json` and is annotated, runs
   `pnpm run check`, and creates the GitHub release from the tag's message. The `docs` workflow
   publishes this site from the same tag.

A tag that has been pushed is not moved. To fix a release, release the next version.
