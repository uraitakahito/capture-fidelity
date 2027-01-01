/**
 * 制御用の待ち受け。頼まれた WACZ を取って、確かめて、答える。
 *
 *   GET  /healthz     起きているか
 *   GET  /__version   自分のバージョン・検収のバージョン・繋いでいる Chromium のバージョン
 *   POST /checks      WACZ 1 本を確かめる。1 度に 1 件だけ (塞がっていれば 429)。token が要る
 *
 * 答えは 2 種類: 判定 (200。同じ・違いあり・判じられない) と、誤り (判定でない答え。下の表)。
 * 誤りの本文は `{ "error": "<訳の語>" }` で、URL は載せない。log にも URL は出さない (URL は署名を含む)。
 *
 *   状態  訳の語                                   やり直して通りうるか
 *   400   bad-request・url-not-allowed             通らない
 *   401   unauthorized                             通らない (token が無い・違う)
 *   409   version-mismatch                         通らない (バージョンを聞き直してから)
 *   422   wacz-unreadable・wacz-too-large・
 *         wacz-redirected・wacz-not-found          通らない
 *   429   busy                                     通りうる (少し後に)
 *   502   wacz-forbidden・wacz-unreachable・
 *         wacz-timeout                             通りうる (wacz-forbidden は、URL を出し直して)
 *   503   chromium-unavailable・not-isolated・
 *         replay-unreachable                       通りうる (直った後に)
 *
 * この待ち受けは、再生するページから届いてはいけない (頼みを装える)。届かない事は、再生の前の確かめが見る。
 *
 * token は、再生するページでない所から来る、装った頼みを断る。サービスが保管庫の network にも居る時、その
 * network の container (外のページを開く Chromium も居る) から、ここに届くため。ページは token を知らないので、
 * 自分の名をこの住所に引き替えて (DNS rebinding)、同じ origin の頼みを装っても通らない。
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { CheckResult } from "../check/check.js";
import { WaczError } from "../wacz/facts.js";
import { type FidelityVersion, toAnswer } from "./answer.js";
import { FetchError, type FetchOptions, type FetchProblem, fetchWacz } from "./fetch-wacz.js";

/**
 * 確かめる側の都合で、判定を出せなかった。
 * - chromium-unavailable  Chromium に繋げない (居ない・途中で居なくなった)
 * - not-isolated          Chromium が、外へ出られない形でない
 * - replay-unreachable    Chromium から、再生用の待ち受けに届かない (住所の設定が違う)
 */
export class CheckUnavailable extends Error {
  override name = "CheckUnavailable";
  constructor(readonly problem: "chromium-unavailable" | "not-isolated" | "replay-unreachable") {
    super(`確かめられない (${problem})`);
  }
}

export interface ControlOptions {
  host: string;
  /** 0 なら、空いている番号。 */
  port: number;
  version: FidelityVersion;
  /** `POST /checks` に要る token (`authorization: Bearer <token>`)。 */
  token: string;
  /** `/__version` の答え。 */
  describe: () => Promise<Record<string, unknown>>;
  fetch: Omit<FetchOptions, "signal">;
  /**
   * WACZ 1 本を確かめる。読めない WACZ は WaczError、確かめる側の都合は CheckUnavailable を投げる。
   * 合図 (signal) が立ったら、途中でやめてよい。
   */
  check: (wacz: Uint8Array, signal: AbortSignal) => Promise<CheckResult>;
  /** 1 件につき 1 行。URL は渡さない。 */
  log: (line: string) => void;
}

export interface Control {
  port: number;
  close: () => Promise<void>;
}

/** 頼みの本文の上限 (byte)。 */
const MAX_BODY = 64 * 1024;
/** 試行の id に使える字。 */
const ATTEMPT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

interface CheckRequest {
  waczUrl: string;
  attemptId: string;
  version: FidelityVersion;
}

/** 頼みの本文を読む。形が違えば undefined。 */
export const parseCheckRequest = (text: string): CheckRequest | undefined => {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const { waczUrl, attemptId, version } = body as Record<string, unknown>;
  if (typeof waczUrl !== "string" || typeof attemptId !== "string") return undefined;
  if (!ATTEMPT_ID.test(attemptId)) return undefined;
  if (typeof version !== "object" || version === null) return undefined;
  const { viewer, judge } = version as Record<string, unknown>;
  if (typeof viewer !== "string" || typeof judge !== "number") return undefined;
  return { waczUrl, attemptId, version: { viewer, judge } };
};

const FETCH_STATUS: Record<Exclude<FetchProblem, "aborted">, number> = {
  "url-not-allowed": 400,
  "wacz-redirected": 422,
  "wacz-not-found": 422,
  "wacz-too-large": 422,
  "wacz-forbidden": 502,
  "wacz-unreachable": 502,
  "wacz-timeout": 502,
};

const send = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
};

const readBody = async (req: IncomingMessage): Promise<string | undefined> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
};

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();

/** 頼みの token が合うか。長さや、どこまで合ったかで、かかる時間が変わらないように、指紋どうしを比べる。 */
const isAuthorized = (req: IncomingMessage, token: string): boolean => {
  const given = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
  return given !== undefined && timingSafeEqual(sha256(given), sha256(token));
};

export const startControl = async (options: ControlOptions): Promise<Control> => {
  let busy = false;

  const check = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = performance.now();
    // 本文は、塞ぐ前に読む (本文を送らない頼みが、待ち受けを塞がないように。本文は 64 KiB まで)
    const text = await readBody(req).catch(() => undefined);
    const request = text === undefined ? undefined : parseCheckRequest(text);
    const attemptId = request?.attemptId ?? "-";
    const done = (status: number, outcome: string, body: unknown): void => {
      // 頼む側が切った後は、答える相手が居ない
      if (!res.destroyed) send(res, status, body);
      options.log(
        `check attempt=${attemptId} status=${String(status)} outcome=${outcome} ` +
          `ms=${String(Math.round(performance.now() - started))}`,
      );
    };
    if (request === undefined) {
      done(400, "bad-request", { error: "bad-request" });
      return;
    }
    if (busy) {
      res.setHeader("retry-after", "5");
      send(res, 429, { error: "busy" });
      return;
    }
    busy = true;
    // 頼む側が繋ぎを切ったら、やめる (次の頼みを、済まない 1 件で待たせない)
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    // 本文を読んでいる間に、もう切られていた時
    if (res.destroyed) abort.abort();
    try {
      if (
        request.version.viewer !== options.version.viewer ||
        request.version.judge !== options.version.judge
      ) {
        done(409, "version-mismatch", { error: "version-mismatch", version: options.version });
        return;
      }
      const wacz = await fetchWacz(request.waczUrl, { ...options.fetch, signal: abort.signal });
      // 取っている間に、もうやめていた時は、確かめに入らない
      abort.signal.throwIfAborted();
      const result = await options.check(wacz, abort.signal);
      const verdict = result.report.verdict;
      done(
        200,
        verdict.verdict === "same" ? "same" : `${verdict.verdict}:${verdict.reason}`,
        toAnswer(result, {
          attemptId,
          version: options.version,
          elapsedMs: Math.round(performance.now() - started),
        }),
      );
    } catch (error) {
      if (abort.signal.aborted) {
        done(499, "aborted", { error: "aborted" });
      } else if (error instanceof FetchError && error.problem !== "aborted") {
        done(FETCH_STATUS[error.problem], error.problem, { error: error.problem });
      } else if (error instanceof WaczError) {
        done(422, "wacz-unreadable", { error: "wacz-unreadable" });
      } else if (error instanceof CheckUnavailable) {
        done(503, error.problem, { error: error.problem });
      } else {
        // 知らない誤り。中身は log に出さない (URL を含みうる)。名だけを残す
        const name = error instanceof Error ? error.name : typeof error;
        done(500, `internal:${name}`, { error: "internal" });
      }
    } finally {
      busy = false;
    }
  };

  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    const route = async (): Promise<void> => {
      if (path === "/healthz" || path === "/__version") {
        if (req.method !== "GET" && req.method !== "HEAD") {
          send(res, 405, { error: "method-not-allowed" });
          return;
        }
        send(res, 200, path === "/healthz" ? { status: "ok" } : await options.describe());
        return;
      }
      if (path === "/checks") {
        if (req.method !== "POST") {
          send(res, 405, { error: "method-not-allowed" });
          return;
        }
        // 本文を読む前に断る
        if (!isAuthorized(req, options.token)) {
          res.setHeader("www-authenticate", "Bearer");
          res.setHeader("connection", "close");
          send(res, 401, { error: "unauthorized" });
          options.log("check attempt=- status=401 outcome=unauthorized");
          return;
        }
        await check(req, res);
        return;
      }
      send(res, 404, { error: "not-found" });
    };
    route().catch(() => {
      if (!res.headersSent) send(res, 500, { error: "internal" });
      else res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};
