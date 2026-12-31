import { describe, expect, it } from "vitest";
import { pickSelfAddress } from "../src/service/self-address.js";

const LOOPBACK = { address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", internal: true };
const of = (address: string, netmask = "255.255.255.0") => ({
  address,
  netmask,
  family: "IPv4",
  internal: false,
});

describe("pickSelfAddress", () => {
  it("container の中: 再生用の待ち受けが gateway に在る時は、同じ network の自分の口を選ぶ", () => {
    expect(pickSelfAddress("192.168.212.1", [LOOPBACK, of("192.168.212.7")])).toBe("192.168.212.7");
  });

  it("口が 2 つ在る時は、再生用の待ち受けと同じ subnet の方を選ぶ", () => {
    expect(
      pickSelfAddress("192.168.212.1", [LOOPBACK, of("192.168.64.5"), of("192.168.212.7")]),
    ).toBe("192.168.212.7");
  });

  it("host で動く時: 再生用の待ち受けの住所が自分の口なら、その住所", () => {
    expect(pickSelfAddress("192.168.212.1", [LOOPBACK, of("10.0.0.4"), of("192.168.212.1")])).toBe(
      "192.168.212.1",
    );
  });

  it("subnet は netmask で見る (/16 の中の別の /24 も同じ network)", () => {
    expect(pickSelfAddress("10.1.0.1", [of("10.1.200.9", "255.255.0.0")])).toBe("10.1.200.9");
    expect(pickSelfAddress("10.2.0.1", [of("10.1.200.9", "255.255.0.0")])).toBe("10.2.0.1");
  });

  it("同じ subnet の口が無い・loopback・名で書かれた時は、渡された host のまま", () => {
    expect(pickSelfAddress("192.168.212.1", [LOOPBACK, of("10.0.0.4")])).toBe("192.168.212.1");
    expect(pickSelfAddress("127.0.0.1", [LOOPBACK])).toBe("127.0.0.1");
    expect(pickSelfAddress("fidelity.internal", [of("192.168.212.7")])).toBe("fidelity.internal");
  });

  it("IPv6 の口は見ない", () => {
    expect(
      pickSelfAddress("192.168.212.1", [
        { address: "fe80::1", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", internal: false },
      ]),
    ).toBe("192.168.212.1");
  });
});
