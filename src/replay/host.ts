/**
 * 再生用の待ち受け。Chromium に、ビューアと、確かめる WACZ 1 本だけを配る。
 *
 * 試行ごとに、当てられない token の付いた path を 1 つ開く (`/<token>/`)。その下に在るのは、
 * ビューアの file と、その試行の WACZ だけ。ほかの試行の物・ほかの file は、ここからは読めない。
 * 試行を閉じると、その path は 404 になる。
 *
 * **この待ち受けだけでは、試行は隔たらない。** token は、同じ browser の context で再生したページからは
 * 隠れない: 再生するページの JavaScript は、ビューアと同じ origin (この待ち受けの host と port) で走り、
 * 残っている service worker の範囲 (= token の path) や IndexedDB を読める。試行の隔ては、試行ごとに
 * browser の context を作って捨てる事と、前の試行を閉じてから次を開く事で保つ (呼ぶ側の仕事)。
 *
 * ビューア (capture-player) は、自分の path の下に service worker を登録する (`/<token>/sw.js`)。
 * 範囲が試行ごとに分かれるので、前の試行の service worker が、後の試行の要求に答える事は無い。
 *
 * ここは、頼みを受ける所ではない (制御用の待ち受けは、別の port に置く)。受けるのは GET と HEAD だけ。
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { VIEWER_FILES, type ViewerFile } from "../viewer/lock.js";

/**
 * 配るビューアの file (viewer.lock.json が固定する 6 つ) と、その Content-Type。
 * これ以外は、viewerDir に在っても配らない。
 */
const VIEWER_TYPES: Readonly<Record<ViewerFile, string>> = {
  "index.html": "text/html; charset=utf-8",
  "ui.js": "text/javascript; charset=utf-8",
  "sw.js": "text/javascript; charset=utf-8",
  __version: "application/json; charset=utf-8",
  "SOURCE.txt": "text/plain; charset=utf-8",
  LICENSE: "text/plain; charset=utf-8",
};

/** 試行の path の下で、WACZ を置く名。 */
const WACZ_NAME = "wacz/archive.wacz";

export interface ReplayHostOptions {
  /** `pnpm run viewer:fetch` が置いた folder。 */
  viewerDir: string;
  /** 待ち受ける住所。Chromium から届く住所にする。 */
  host: string;
  /** 待ち受ける port。0 なら、空いている番号。 */
  port: number;
}

export interface Attempt {
  /** 試行の path (`/<token>/`)。ビューアを開く時の頭。 */
  path: string;
  /** その試行の WACZ の path (`/<token>/wacz/archive.wacz`)。ビューアの `source` に渡す。 */
  waczPath: string;
  /** 試行を閉じる。以後、その path は 404。 */
  close: () => void;
}

export interface ReplayHost {
  /** 実際に待ち受けている port。 */
  port: number;
  /** 試行を 1 つ開き、その WACZ を配り始める。 */
  open: (wacz: Uint8Array) => Attempt;
  /** 待ち受けを止める。開いている試行も閉じる。 */
  close: () => Promise<void>;
}

const COMMON_HEADERS: OutgoingHttpHeaders = {
  // 試行ごとに中身が違う。貯めさせない
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

const send = (
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: OutgoingHttpHeaders,
  body: Uint8Array,
): void => {
  res.writeHead(status, { ...COMMON_HEADERS, ...headers, "content-length": body.length });
  res.end(req.method === "HEAD" ? undefined : body);
};

const sendText = (
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  text: string,
): void => {
  send(req, res, status, { "content-type": "text/plain; charset=utf-8" }, Buffer.from(text));
};

/**
 * `Range` の見出しを読む (RFC 9110 の 14 節)。
 * - 範囲 1 つ (`bytes=a-b`・`bytes=a-`・`bytes=-n`) は、始まりと終わり (どちらも含む) を返す。
 * - 形は正しいが、長さの外の範囲は "unsatisfiable" (416 で答える)。
 * - 単位が bytes でない・範囲が 2 つ以上・形の違う字は "ignore" (見出しが無かった物として、丸ごと返す)。
 */
export const parseRange = (
  header: string,
  size: number,
): { start: number; end: number } | "unsatisfiable" | "ignore" => {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (match === null) return "ignore";
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return "ignore";
  if (first === "") {
    // 終わりから n byte
    const count = Number(last);
    if (count === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - count), end: size - 1 };
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return "ignore";
  if (start >= size) return "unsatisfiable";
  return { start, end: last === "" ? size - 1 : Math.min(Number(last), size - 1) };
};

const sendWacz = (req: IncomingMessage, res: ServerResponse, wacz: Uint8Array): void => {
  const base: OutgoingHttpHeaders = {
    "content-type": "application/wacz+zip",
    "accept-ranges": "bytes",
  };
  const header = req.headers.range;
  const range = header === undefined ? "ignore" : parseRange(header, wacz.length);
  if (range === "ignore") {
    send(req, res, 200, base, wacz);
    return;
  }
  if (range === "unsatisfiable") {
    send(
      req,
      res,
      416,
      { ...base, "content-range": `bytes */${String(wacz.length)}` },
      new Uint8Array(),
    );
    return;
  }
  send(
    req,
    res,
    206,
    {
      ...base,
      "content-range": `bytes ${String(range.start)}-${String(range.end)}/${String(wacz.length)}`,
    },
    wacz.subarray(range.start, range.end + 1),
  );
};

/** 待ち受けを始める。ビューアの file は、始める時に 1 度だけ読む (1 つでも無ければ、始めずに落ちる)。 */
export const startReplayHost = async (options: ReplayHostOptions): Promise<ReplayHost> => {
  const viewer = new Map<string, { type: string; body: Uint8Array }>();
  for (const name of VIEWER_FILES) {
    viewer.set(name, {
      type: VIEWER_TYPES[name],
      body: await readFile(join(options.viewerDir, name)),
    });
  }
  const attempts = new Map<string, Uint8Array>();

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("allow", "GET, HEAD");
      sendText(req, res, 405, "method not allowed");
      return;
    }
    // query は見ない (ビューアは `?source=…` を自分で読む)。path は、書かれた字のまま照らす
    const path = (req.url ?? "").split("?")[0] ?? "";
    const match = /^\/([0-9a-f]{32})\/(.*)$/.exec(path);
    const wacz = match === null ? undefined : attempts.get(match[1] ?? "");
    if (match === null || wacz === undefined) {
      sendText(req, res, 404, "not found");
      return;
    }
    const name = match[2] === "" ? "index.html" : (match[2] ?? "");
    if (name === WACZ_NAME) {
      sendWacz(req, res, wacz);
      return;
    }
    const file = viewer.get(name);
    if (file === undefined) {
      sendText(req, res, 404, "not found");
      return;
    }
    send(req, res, 200, { "content-type": file.type }, file.body);
  };

  const server = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    port: (server.address() as AddressInfo).port,
    open: (wacz) => {
      const token = randomBytes(16).toString("hex");
      attempts.set(token, wacz);
      return {
        path: `/${token}/`,
        waczPath: `/${token}/${WACZ_NAME}`,
        close: () => {
          attempts.delete(token);
        },
      };
    },
    close: async () => {
      attempts.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      });
    },
  };
};
