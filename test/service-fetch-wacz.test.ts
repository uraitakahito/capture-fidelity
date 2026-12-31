import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FetchError, fetchWacz, isAllowedUrl } from "../src/service/fetch-wacz.js";
import { startStore, type Store } from "./helpers/store.js";

const BODY = new Uint8Array(1000).fill(7);
let store: Store;
let options: { allowedOrigin: string; maxBytes: number; timeoutMs: number };

beforeAll(async () => {
  store = await startStore({ "a.wacz": BODY });
  options = { allowedOrigin: store.origin, maxBytes: 4096, timeoutMs: 2_000 };
});

afterAll(async () => {
  await store.close();
});

const problemOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => "resolved",
    (error: unknown) => (error instanceof FetchError ? error.problem : error),
  );

describe("isAllowedUrl", () => {
  const ORIGIN = "http://store.example:8333";

  it("設定の宛先 (scheme・host・port が同じ) だけを通す", () => {
    expect(isAllowedUrl("http://store.example:8333/bucket/key?X-Amz-Signature=1", ORIGIN)).toBe(
      true,
    );
    expect(isAllowedUrl("https://store.example:8333/bucket/key", ORIGIN)).toBe(false);
    expect(isAllowedUrl("http://store.example:8334/bucket/key", ORIGIN)).toBe(false);
    expect(isAllowedUrl("http://store.example.evil.test:8333/bucket/key", ORIGIN)).toBe(false);
    expect(isAllowedUrl("http://127.0.0.1:8333/bucket/key", ORIGIN)).toBe(false);
  });

  it("名乗りを含む URL・http(s) でない URL・URL でない字は通さない", () => {
    // `store.example:8333@evil.test` の形で、宛先を取り違えさせる手
    expect(isAllowedUrl("http://store.example:8333@evil.test/key", ORIGIN)).toBe(false);
    expect(isAllowedUrl("http://user@store.example:8333/key", ORIGIN)).toBe(false);
    expect(isAllowedUrl("file:///etc/passwd", ORIGIN)).toBe(false);
    expect(isAllowedUrl("/bucket/key", ORIGIN)).toBe(false);
  });
});

describe("fetchWacz", () => {
  it("期限の内の URL から、中身を取る", async () => {
    const bytes = await fetchWacz(store.urlFor("a.wacz"), options);

    expect(Buffer.compare(bytes, BODY)).toBe(0);
  });

  it("設定の宛先でない URL は、取りに行かずに断る", async () => {
    const before = store.requests.length;

    expect(
      await problemOf(
        fetchWacz(store.urlFor("a.wacz"), { ...options, allowedOrigin: "http://127.0.0.1:1" }),
      ),
    ).toBe("url-not-allowed");
    expect(store.requests).toHaveLength(before);
  });

  it("期限の切れた URL (宛先が 403) は wacz-forbidden", async () => {
    expect(await problemOf(fetchWacz(store.urlFor("a.wacz", -1), options))).toBe("wacz-forbidden");
  });

  it("無い物 (404) は wacz-not-found", async () => {
    expect(await problemOf(fetchWacz(store.urlFor("none.wacz"), options))).toBe("wacz-not-found");
  });

  it("転送には従わない (wacz-redirected)", async () => {
    expect(await problemOf(fetchWacz(`${store.origin}/redirect`, options))).toBe("wacz-redirected");
  });

  it("名乗った長さが上限を超えれば、本文を読まずに wacz-too-large", async () => {
    expect(await problemOf(fetchWacz(store.urlFor("a.wacz"), { ...options, maxBytes: 999 }))).toBe(
      "wacz-too-large",
    );
  });

  it("長さを名乗らない答えも、読みながら数えて、上限で止める", async () => {
    expect(await problemOf(fetchWacz(`${store.origin}/stream?bytes=1000000`, options))).toBe(
      "wacz-too-large",
    );
  });

  it("本文が来ないまま時間が過ぎれば wacz-timeout", async () => {
    expect(await problemOf(fetchWacz(`${store.origin}/hang`, { ...options, timeoutMs: 100 }))).toBe(
      "wacz-timeout",
    );
  });

  it("頼む側がやめたら aborted", async () => {
    const abort = new AbortController();
    const run = problemOf(fetchWacz(`${store.origin}/hang`, { ...options, signal: abort.signal }));
    setTimeout(() => {
      abort.abort();
    }, 50);

    expect(await run).toBe("aborted");
  });

  it("届かない宛先は wacz-unreachable", async () => {
    expect(
      await problemOf(
        fetchWacz("http://127.0.0.1:9/a.wacz", { ...options, allowedOrigin: "http://127.0.0.1:9" }),
      ),
    ).toBe("wacz-unreachable");
  });

  it("誤りの文に、URL を載せない", async () => {
    const error = await fetchWacz(store.urlFor("a.wacz", -1), options).catch(
      (caught: unknown) => caught,
    );

    expect(String(error)).not.toContain("signature");
    expect(String(error)).not.toContain(store.origin);
  });
});
