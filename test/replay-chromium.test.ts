import { describe, expect, it } from "vitest";
import { hostPort, isolationArgs, MANAGED_POLICY, replayOrigin } from "../src/replay/chromium.js";

const ADDRESS = { host: "192.0.2.10", port: 18513 };

describe("isolationArgs", () => {
  it("proxy を誰も待ち受けていない所に向け、再生用の待ち受けだけを proxy の外に置く", () => {
    const args = isolationArgs(ADDRESS);

    expect(args).toContain("--proxy-server=http://127.0.0.1:9");
    expect(args).toContain("--proxy-bypass-list=<-loopback>;192.0.2.10:18513");
  });

  it("再生用の待ち受けの origin だけを、安全な origin として扱わせる (service worker のため)", () => {
    expect(isolationArgs(ADDRESS)).toContain(
      "--unsafely-treat-insecure-origin-as-secure=http://192.0.2.10:18513",
    );
  });

  it("proxy を通らない道 (QUIC・WebRTC の UDP・名前の先引き) を止める旗を含む", () => {
    const args = isolationArgs(ADDRESS);

    expect(args).toContain("--disable-quic");
    expect(args).toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
    expect(args).toContain("--dns-prefetch-disable");
  });

  it("どの旗も空白を含まない (環境変数 1 つに、空白で区切って渡せる)", () => {
    for (const arg of isolationArgs(ADDRESS)) expect(arg).not.toMatch(/\s/);
  });

  it("旗に書けない字を含む host は断る (proxy の外に置く宛先を、足させない)", () => {
    for (const host of ["192.0.2.10;*", "a b", "*", "", "[::1]", "host,other"]) {
      expect(() => isolationArgs({ host, port: 18513 }), host).toThrow(RangeError);
    }
  });

  it("port が 1〜65535 の整数でなければ断る", () => {
    for (const port of [0, 65536, 1.5, Number.NaN, -1]) {
      expect(() => isolationArgs({ host: "192.0.2.10", port }), String(port)).toThrow(RangeError);
    }
  });
});

describe("hostPort・replayOrigin", () => {
  it("住所を host:port と、http の origin にする", () => {
    expect(hostPort(ADDRESS)).toBe("192.0.2.10:18513");
    // origin は、URL の決まりで整えた形 (Chromium が要求の URL に書く形) になる
    expect(replayOrigin({ host: "replay.internal", port: 80 })).toBe("http://replay.internal");
    expect(replayOrigin({ host: "Replay.Internal", port: 18513 })).toBe(
      "http://replay.internal:18513",
    );
    expect(replayOrigin({ host: "192.168.212.1", port: 18513 })).toBe("http://192.168.212.1:18513");
  });
});

describe("MANAGED_POLICY", () => {
  it("WebRTC に、proxy を通らない UDP を使わせない", () => {
    expect(MANAGED_POLICY).toEqual({ WebRtcIPHandling: "disable_non_proxied_udp" });
  });
});
