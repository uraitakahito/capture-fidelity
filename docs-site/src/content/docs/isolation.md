---
title: Isolation
description: The Chromium that replays must not reach the outside — the four things that make it so, what capture-fidelity checks before a replay, and what the viewer cannot stop.
---

The Chromium that replays must be isolated: it may reach the replay listener (the listener that
serves the viewer and the one WACZ being checked) and nothing else. WACZ stands for Web Archive
Collection Zipped, one ZIP file that holds an archived page.

## Why

A replayed page runs scripts written by someone else. They must not reach the outside, and they
must not reach the listener that takes requests for checks either: a page that reached it could
pose as a caller.

capture-fidelity does not start Chromium. It connects to one over CDP (Chrome DevTools Protocol)
and refuses to replay unless that Chromium is isolated.

## The four things that make a Chromium isolated

### 1. Command-line flags

```sh
node dist/main.js chromium args --replay <host:port>
```

prints the flags. `<host:port>` is the address the replay listener binds to, as Chromium sees it.
None of the flags contains a space, so they can be passed in one environment variable, separated
by spaces.

What the flags do:

- `--proxy-server` points at a place where nobody listens. Every request that goes through the
  proxy ends there, and no name is looked up.
- `--proxy-bypass-list` leaves one thing outside the proxy: the replay listener. `<-loopback>` in
  it takes away the rule that loopback is outside the proxy by itself, so that a page cannot reach
  the CDP listener in Chromium's own container.
- QUIC is turned off: it uses UDP (User Datagram Protocol), which does not go through the proxy.
- WebRTC (Web Real-Time Communication) is told not to use UDP that does not go through the proxy.
  **The flag alone does not do it**; see the policy below.
- The replay listener speaks plain HTTP, and a service worker runs only on a secure origin, so
  that one origin is treated as secure.

### 2. The managed policy

```sh
node dist/main.js chromium policy
```

prints a policy as JSON. Save it as a JSON file in Chromium's managed policy directory
(`/etc/chromium/policies/managed/` for Debian's Chromium).

The flags alone do not stop WebRTC from sending UDP. The policy does.

### 3. A host-only network

A network from which Chromium reaches nothing beyond the machine it runs on: a host-only network,
or one shared only with the service.

Such a network does not hide the host itself. A container on it can still connect to whatever the
host listens for on every interface. The flags are what keep pages away from those, and the check
below confirms it.

### 4. No DNS resolver

No DNS (Domain Name System) resolver for Chromium (with Apple Container,
`container run --no-dns`). A host-only network may still hand out a resolver that forwards names
to the outside.

## What is checked before a replay

capture-fidelity checks the first two, the flags and the policy, before it replays anything:
before every run of [`check`](/check/), and before every request to [the service](/service/),
which connects to Chromium anew each time. Until the check passes, not one WACZ is replayed.

It cannot see the network or the resolver from where it stands. Those belong to whoever starts
Chromium.

The check is made from inside Chromium. A page there tries to reach, in turn:

| What the page tries                                                 | What must happen                                                         |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Another port of this service (a listener opened only for the check) | The proxy stops it. Only the replay listener was left outside the proxy. |
| Loopback, where Chromium's own CDP listener is                      | The proxy stops it.                                                      |
| The control listener and Chromium's CDP endpoint (the service only) | The proxy stops it. A page that reached them could pose as a caller.     |
| The replay listener                                                 | It answers. If not, the address given for it is wrong.                   |
| A UDP port of this service, by WebRTC                               | Nothing arrives. That is the managed policy at work.                     |

If any of the first three is reached, or is stopped by something other than the proxy, or
anything arrives over UDP, capture-fidelity does not replay. The service answers `503` with
`not-isolated`, or with `replay-unreachable` when Chromium cannot reach the replay listener.

The [end-to-end tests](/development/) check, in real Chromiums, that an isolated Chromium lets
nothing out, and that a Chromium is refused when it was started without the flags, without the
loopback rule or without the policy, or when its pages can reach the control listener.

## What the viewer cannot stop

The viewer answers a replayed page from the archive: its service worker answers the requests a
page makes in the ordinary way. That is not what keeps a page in.

The test page `egress` tries to reach a listener that is not part of the archive in many ways: by
`fetch`, an image, a beacon, WebSocket, EventSource, a sandboxed frame, a worker, WebRTC, a
preconnect, WebTransport and the Presentation API, by address and by a name that does not exist.
The viewer answers most of these from the archive. What gets past it, in a Chromium that is not
isolated, is the WebRTC traffic and the lookup of the name.

So what stops a page is not the viewer but the four things above.
