# Notices

capture-fidelity's own code is released into the public domain (see [LICENSE](LICENSE)).

To replay an archived page, capture-fidelity uses the viewer built by
[capture-player](https://github.com/uraitakahito/capture-player). The viewer is **not part of
this repository**. `pnpm run viewer:fetch` downloads it from capture-player's release into
`viewer/` (which git ignores), and refuses anything that does not match `viewer.lock.json`.

| Work           | Version | Source                                                        | License           |
| -------------- | ------- | ------------------------------------------------------------- | ----------------- |
| capture-player | v0.14.0 | <https://github.com/uraitakahito/capture-player/tree/v0.14.0> | AGPL-3.0-or-later |

capture-player is a modified version of ReplayWeb.page, wabac.js and wombat by Webrecorder; its
own [NOTICE.md](https://github.com/uraitakahito/capture-player/blob/v0.14.0/NOTICE.md) lists what
was modified. The downloaded viewer carries its licence text (`viewer/LICENSE`) and a pointer to
its source (`viewer/SOURCE.txt`). Anything that ships the viewer together with capture-fidelity
(a container image, for example) must ship those two files with it, and keep this notice.

capture-fidelity does not link the viewer into its own code. It serves the viewer's files to a
browser and drives that browser from outside.
