# Test fixtures

Everything here is synthetic. The pages were written for capture-fidelity and are not copies of
any real site.

## `pages/`

The source of the pages that were captured.

| Page      | What it is for                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `static/` | A page that does not move: one stylesheet, one image, text. A faithful replay shows exactly the screenshot taken at capture time.                                                                                                                                                                                                                                                                                                                                                  |
| `video/`  | A looping video fills the top half; the text below it does not move. The video was generated with `ffmpeg` (`testsrc2`).                                                                                                                                                                                                                                                                                                                                                           |
| `egress/` | After loading, the page tries to reach a listener that is not part of the archive, by `fetch`, an image, a beacon, WebSocket, EventSource, a sandboxed frame, a worker, WebRTC, a preconnect, WebTransport and the Presentation API, by address and by a name that does not exist. The viewer answers most of these from the archive; what gets past it in a Chromium that is not isolated is the WebRTC traffic and the lookup of the name. A replay must let none of it through. |

## `wacz/`

The pages above, captured by BrowserHive 35.7.0 (revision 302e8b9e) with Chromium 156.0.8078.79 from
`http://192.168.212.1:18520/` (a host-only test network; the address is not routable).

| File                     | Capture                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `static.wacz`            | `pages/static/`, with the screenshot taken after loading                              |
| `static-no-picture.wacz` | `pages/static/`, captured with screenshots turned off                                 |
| `static-2x.wacz`         | `pages/static/`, captured at device pixel ratio 2. The screenshot is still 1280 × 800 |
| `video.wacz`             | `pages/video/`                                                                        |
| `egress.wacz`            | `pages/egress/`                                                                       |

The end-to-end tests replay these in a Chromium on a network with the same address range, because
the `egress` page has the address of the listener it tries to reach written into it
(`192.168.212.1`).

To capture them again, serve `pages/` at `http://192.168.212.1:18520/` and capture each page with
BrowserHive (`--stage-screenshots`, and without it for `static-no-picture.wacz`). The archives
will differ byte for byte (record IDs and dates); the tests read what they need from the archive.
