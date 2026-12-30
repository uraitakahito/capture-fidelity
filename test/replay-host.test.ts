import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseRange, type ReplayHost, startReplayHost } from "../src/replay/host.js";

const VIEWER: Record<string, string> = {
  "index.html": "<!doctype html><title>viewer</title>",
  "ui.js": "console.log('ui');",
  "sw.js": "console.log('sw');",
  __version: '{"version":"v9.8.7","revision":"0123456"}',
  "SOURCE.txt": "source\n",
  LICENSE: "license\n",
};

/** 中身を見分けられる、作り物の WACZ (0〜255 を繰り返す 1000 byte)。 */
const waczOf = (seed: number): Uint8Array =>
  Uint8Array.from({ length: 1000 }, (_, index) => (index + seed) % 256);

let workDir: string;
let viewerDir: string;
let host: ReplayHost;
let origin: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "capture-fidelity-test-host-"));
  viewerDir = join(workDir, "viewer");
  await mkdir(viewerDir);
  for (const [name, body] of Object.entries(VIEWER)) await writeFile(join(viewerDir, name), body);
  // 置いてあっても、配らない file (viewerDir の中と、その 1 つ上)
  await writeFile(join(viewerDir, "secret.txt"), "配らない");
  await writeFile(join(workDir, "outside.txt"), "配らない");
  host = await startReplayHost({ viewerDir, host: "127.0.0.1", port: 0 });
  origin = `http://127.0.0.1:${String(host.port)}`;
});

afterEach(async () => {
  await host.close();
  await rm(workDir, { recursive: true, force: true });
});

/**
 * path を、書いた字のまま送る。`fetch` は、送る前に `..` と `%2e%2e` を畳んでしまうので、
 * 遡る書き方を試すには使えない。
 */
const statusOfRawPath = (path: string): Promise<number> =>
  new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: host.port, path, method: "GET" }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    })
      .on("error", reject)
      .end();
  });

const bytesOf = async (response: Response): Promise<Uint8Array> =>
  new Uint8Array(await response.arrayBuffer());

describe("再生用の待ち受け", () => {
  it("試行の path で、ビューアの file を配る", async () => {
    const attempt = host.open(waczOf(0));

    const index = await fetch(`${origin}${attempt.path}`);
    const sw = await fetch(`${origin}${attempt.path}sw.js`);

    expect(attempt.path).toMatch(/^\/[0-9a-f]{32}\/$/);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await index.text()).toBe(VIEWER["index.html"]);
    expect(sw.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await sw.text()).toBe(VIEWER["sw.js"]);
    expect(index.headers.get("cache-control")).toBe("no-store");
  });

  it("query が付いていても、同じ file を返す (ビューアは ?source= を自分で読む)", async () => {
    const attempt = host.open(waczOf(0));

    const response = await fetch(`${origin}${attempt.path}?source=x&embed=replayonly`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(VIEWER["index.html"]);
  });

  it("その試行の WACZ を、丸ごと返す", async () => {
    const wacz = waczOf(3);
    const attempt = host.open(wacz);

    const response = await fetch(`${origin}${attempt.waczPath}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/wacz+zip");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(await bytesOf(response)).toEqual(wacz);
  });

  it("Range の要求には、その範囲だけを 206 で返す", async () => {
    const wacz = waczOf(3);
    const attempt = host.open(wacz);

    const middle = await fetch(`${origin}${attempt.waczPath}`, {
      headers: { range: "bytes=10-19" },
    });
    const tail = await fetch(`${origin}${attempt.waczPath}`, { headers: { range: "bytes=-5" } });
    const rest = await fetch(`${origin}${attempt.waczPath}`, { headers: { range: "bytes=990-" } });

    expect(middle.status).toBe(206);
    expect(middle.headers.get("content-range")).toBe("bytes 10-19/1000");
    expect(await bytesOf(middle)).toEqual(wacz.subarray(10, 20));
    expect(tail.headers.get("content-range")).toBe("bytes 995-999/1000");
    expect(await bytesOf(tail)).toEqual(wacz.subarray(995));
    expect(rest.headers.get("content-range")).toBe("bytes 990-999/1000");
    expect(await bytesOf(rest)).toEqual(wacz.subarray(990));
  });

  it("満たせない Range には 416 を返す", async () => {
    const attempt = host.open(waczOf(0));

    const response = await fetch(`${origin}${attempt.waczPath}`, {
      headers: { range: "bytes=1000-" },
    });

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */1000");
  });

  it("読めない Range (知らない単位・範囲 2 つ) は無視して、丸ごと返す", async () => {
    const wacz = waczOf(3);
    const attempt = host.open(wacz);

    for (const range of ["items=0-9", "bytes=0-1,5-6", "bytes=abc"]) {
      const response = await fetch(`${origin}${attempt.waczPath}`, { headers: { range } });

      expect(response.status, range).toBe(200);
      expect(response.headers.get("content-range"), range).toBeNull();
      expect(await bytesOf(response), range).toEqual(wacz);
    }
  });

  it("HEAD には、長さだけを答えて本体を送らない", async () => {
    const attempt = host.open(waczOf(0));

    const response = await fetch(`${origin}${attempt.waczPath}`, { method: "HEAD" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("1000");
    expect(await bytesOf(response)).toHaveLength(0);
  });

  it("試行ごとに、別の path と別の WACZ になる (ほかの試行の物は読めない)", async () => {
    const first = host.open(waczOf(1));
    const second = host.open(waczOf(2));

    expect(first.path).not.toBe(second.path);
    expect(await bytesOf(await fetch(`${origin}${first.waczPath}`))).toEqual(waczOf(1));
    expect(await bytesOf(await fetch(`${origin}${second.waczPath}`))).toEqual(waczOf(2));
  });

  it("閉じた試行の path は 404 になる (ほかの試行は、そのまま)", async () => {
    const first = host.open(waczOf(1));
    const second = host.open(waczOf(2));

    first.close();

    expect((await fetch(`${origin}${first.path}`)).status).toBe(404);
    expect((await fetch(`${origin}${first.waczPath}`)).status).toBe(404);
    expect((await fetch(`${origin}${second.waczPath}`)).status).toBe(200);
  });

  it("token の無い path・知らない token・配らない file は 404", async () => {
    const attempt = host.open(waczOf(0));

    expect((await fetch(`${origin}/`)).status).toBe(404);
    expect((await fetch(`${origin}/sw.js`)).status).toBe(404);
    expect((await fetch(`${origin}/${"0".repeat(32)}/`)).status).toBe(404);
    expect((await fetch(`${origin}${attempt.path}secret.txt`)).status).toBe(404);
    expect((await fetch(`${origin}${attempt.path}wacz/other.wacz`)).status).toBe(404);
    // 対照: 同じ試行の、配る file は 200
    expect((await fetch(`${origin}${attempt.path}ui.js`)).status).toBe(200);
  });

  it("path を遡る書き方では、viewerDir の外の file に届かない", async () => {
    const attempt = host.open(waczOf(0));

    // どれも、path を解いて遡る書き方なら workDir の outside.txt に着く
    expect(await statusOfRawPath(`${attempt.path}../outside.txt`)).toBe(404);
    expect(await statusOfRawPath(`${attempt.path}%2e%2e/outside.txt`)).toBe(404);
    expect(await statusOfRawPath(`${attempt.path}..%2foutside.txt`)).toBe(404);
    // 対照: 字のままの path は、その試行の file に着く
    expect(await statusOfRawPath(`${attempt.path}ui.js`)).toBe(200);
  });

  it("path を遡る書き方では、ほかの試行の WACZ に届かない", async () => {
    const first = host.open(waczOf(1));
    const second = host.open(waczOf(2));
    const viaFirst = (dots: string): string => `${first.path}${dots}${second.waczPath}`;

    expect(await statusOfRawPath(viaFirst(".."))).toBe(404);
    expect(await statusOfRawPath(viaFirst("%2e%2e"))).toBe(404);
    // 対照: 遡らずに書けば、2 つ目の試行の WACZ に着く
    expect(await statusOfRawPath(second.waczPath)).toBe(200);
  });

  it("GET と HEAD のほかは 405", async () => {
    const attempt = host.open(waczOf(0));

    const response = await fetch(`${origin}${attempt.path}`, { method: "POST", body: "x" });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });

  it("待ち受けを止めると、開いていた試行にも繋がらない", async () => {
    const other = await startReplayHost({ viewerDir, host: "127.0.0.1", port: 0 });
    const attempt = other.open(waczOf(0));
    const url = `http://127.0.0.1:${String(other.port)}${attempt.path}`;
    expect((await fetch(url)).status).toBe(200);

    await other.close();

    await expect(fetch(url)).rejects.toThrow();
  });

  it("ビューアの file が 1 つでも無ければ、始めない", async () => {
    await rm(join(viewerDir, "sw.js"));

    await expect(startReplayHost({ viewerDir, host: "127.0.0.1", port: 0 })).rejects.toThrow();
  });
});

describe("parseRange", () => {
  it("始まりと終わり・始まりだけ・終わりからの長さ、を読む", () => {
    expect(parseRange("bytes=0-0", 1000)).toEqual({ start: 0, end: 0 });
    expect(parseRange("bytes=10-19", 1000)).toEqual({ start: 10, end: 19 });
    expect(parseRange("bytes=990-", 1000)).toEqual({ start: 990, end: 999 });
    expect(parseRange("bytes=-5", 1000)).toEqual({ start: 995, end: 999 });
  });

  it("終わりが長さを超える時は、長さまでに切る", () => {
    expect(parseRange("bytes=990-5000", 1000)).toEqual({ start: 990, end: 999 });
    expect(parseRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
  });

  it("単位の字の大小は問わない", () => {
    expect(parseRange("Bytes=10-19", 1000)).toEqual({ start: 10, end: 19 });
    expect(parseRange("BYTES=-5", 1000)).toEqual({ start: 995, end: 999 });
  });

  it("形は正しいが、長さの外の範囲は unsatisfiable", () => {
    expect(parseRange("bytes=1000-", 1000)).toBe("unsatisfiable");
    expect(parseRange("bytes=1000-2000", 1000)).toBe("unsatisfiable");
    expect(parseRange("bytes=-0", 1000)).toBe("unsatisfiable");
    expect(parseRange("bytes=0-", 0)).toBe("unsatisfiable");
    expect(parseRange("bytes=-5", 0)).toBe("unsatisfiable");
  });

  it("知らない単位・範囲 2 つ・形の違う字は ignore", () => {
    expect(parseRange("items=0-1", 1000)).toBe("ignore");
    expect(parseRange("bytes=0-1,5-6", 1000)).toBe("ignore");
    expect(parseRange("bytes=-", 1000)).toBe("ignore");
    expect(parseRange("bytes=20-10", 1000)).toBe("ignore");
    expect(parseRange("bytes=a-b", 1000)).toBe("ignore");
    expect(parseRange("", 1000)).toBe("ignore");
  });
});
