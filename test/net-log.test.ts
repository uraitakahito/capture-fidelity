import { describe, expect, it } from "vitest";
import { readNetLog } from "./e2e/net-log.js";

// e2e の試験が、Chromium の net-log から「名前を引いた」「UDP を送った」を読む助け。
// 読み違えると、e2e の「引かない・送らない」は、見えていないだけかもしれない。形を、Chromium 無しで見ておく。
const HEAD = `{"constants": {"logEventTypes": {"HOST_RESOLVER_MANAGER_REQUEST": 3, "HOST_RESOLVER_MANAGER_JOB": 4, "DNS_TRANSACTION_QUERY": 5, "UDP_CONNECT": 7, "UDP_BYTES_SENT": 8, "URL_REQUEST_START_JOB": 9, "TCP_CONNECT_ATTEMPT": 10}},
"events": [
`;

const log = (...events: object[]): string =>
  HEAD + events.map((event) => `${JSON.stringify(event)},`).join("\n");

describe("readNetLog", () => {
  it("名前を引く仕事と、resolver への問い合わせから、名前を読む (scheme・port・終わりの点を除く)", () => {
    const found = readNetLog(
      log(
        { type: 4, params: { host: "https://a.example.test" }, source: { id: 1 } },
        { type: 4, params: { host: { host: "b.example.test", port: 80 } }, source: { id: 2 } },
        { type: 4, params: { host: "http://a.example.test:8080" }, source: { id: 3 } },
        { type: 5, params: { qname: "c.example.test." }, source: { id: 4 } },
        // 仕事の終わり (params に host が無い)
        { type: 4, params: { net_error: -137 }, source: { id: 1 } },
      ),
    );

    expect(found.resolved).toEqual(["a.example.test", "b.example.test", "c.example.test"]);
    expect(found.asked).toEqual([]);
    expect(found.udpSent).toEqual([]);
  });

  it("手元の cache だけを見る問い (仕事の無い REQUEST) は、引いたと数えない", () => {
    // 外へ出られない形の Chromium にも在る: 問いは出るが、仕事を作らずに、すぐ終わる
    const found = readNetLog(
      log(
        { type: 3, params: { host: "https://a.example.test" }, source: { id: 1 } },
        { type: 3, params: { net_error: -105 }, source: { id: 1 } },
      ),
    );

    expect(found.resolved).toEqual([]);
    // 問うた事は、別の欄に残る (log が書かれている事の印に使う)
    expect(found.asked).toEqual(["a.example.test"]);
  });

  it("UDP を送った宛先を読む (出来事に宛先が無ければ、その socket が繋いだ宛先)", () => {
    const found = readNetLog(
      log(
        { type: 8, params: { address: "192.0.2.1:3478", byte_count: 20 }, source: { id: 1 } },
        { type: 7, params: { address: "192.0.2.2:53" }, source: { id: 2 } },
        { type: 8, params: { byte_count: 30 }, source: { id: 2 } },
        { type: 8, params: { byte_count: 30 }, source: { id: 9 } },
      ),
    );

    expect(found.udpSent).toEqual(["192.0.2.1:3478", "192.0.2.2:53", "unknown"]);
  });

  it("繋いだだけで、送っていない UDP は数えない", () => {
    const found = readNetLog(
      log({ type: 7, params: { address: "192.0.2.2:53" }, source: { id: 2 } }),
    );

    expect(found.udpSent).toEqual([]);
  });

  it("TCP で繋ごうとした宛先を読む (終わりの出来事には宛先が無い)", () => {
    const found = readNetLog(
      log(
        { type: 10, params: { address: "192.0.2.1:443" }, source: { id: 1 } },
        { type: 10, params: { net_error: -109 }, source: { id: 1 } },
      ),
    );

    expect(found.tcpTried).toEqual(["192.0.2.1:443"]);
  });

  it("ほかの出来事と、書きかけの終わりの行は読み飛ばす", () => {
    const found = readNetLog(
      `${log({ type: 9, params: { url: "http://a.example.test/" }, source: { id: 1 } })}\n{"type": 4, "params": {"host": "cut.exam`,
    );

    expect(found).toEqual({ asked: [], resolved: [], udpSent: [], tcpTried: [] });
  });

  it("出来事の名が定数に無い log は断る (名が替わった時に、黙って 0 と読まない)", () => {
    const head = HEAD.replace('"DNS_TRANSACTION_QUERY": 5, ', "");

    expect(() => readNetLog(head)).toThrow("出来事の名が無い: DNS_TRANSACTION_QUERY");
  });

  it("頭 (定数) の無い字は断る (空の log を「何も無かった」と読まない)", () => {
    expect(() => readNetLog("")).toThrow("net-log の頭");
  });
});
