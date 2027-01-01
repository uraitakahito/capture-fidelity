/**
 * 命令の入口。
 *
 *   node dist/main.js viewer fetch            viewer.lock.json の固定どおりに取り、viewer/ に置く
 *   node dist/main.js viewer update vX.Y.Z    その tag の束から、viewer.lock.json を作り直す
 *   node dist/main.js chromium args --replay <host:port>
 *                                             Chromium を外へ出られなくする起動の旗を出す
 *   node dist/main.js chromium policy         Chromium の管理の policy (JSON) を出す
 *   node dist/main.js check <WACZ>… --cdp <URL> --replay <host:port> [--out <folder>]
 *                                             WACZ を再生し、撮った時の絵と比べて、判定を出す
 *   node dist/main.js serve --cdp <URL> --replay <host:port> --wacz-origin <origin>
 *                                             頼まれた WACZ を取って確かめる待ち受けを起こす
 *
 * viewer の 2 つと check・serve は、打った folder の viewer.lock.json と viewer/ を使う。
 * 終わりの値: 0 = 済んだ (check は、判定に依らない)・1 = 断った (訳を出す。check は、読めない WACZ が
 * 1 本でも在った時も)・2 = 打ち方が違う。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { type CheckResult, checkWacz } from "./check/check.js";
import { finishRun } from "./check/finish.js";
import {
  checkThresholds,
  DEFAULT_THRESHOLDS,
  JUDGE_VERSION,
  type Thresholds,
} from "./check/judge.js";
import {
  numbersLine,
  renderHtml,
  type ReportEntry,
  uniqueName,
  verdictLabel,
} from "./check/report.js";
import { isolationArgs, MANAGED_POLICY, type ReplayAddress } from "./replay/chromium.js";
import { startReplayHost } from "./replay/host.js";
import { connectReplayer, ReplayError } from "./replay/replayer.js";
import { readEnv, tokenProblem } from "./service/env.js";
import { pickSelfAddress } from "./service/self-address.js";
import { startService } from "./service/serve.js";
import { fetchViewer, makeLock, ViewerRefused } from "./viewer/fetch.js";
import { formatLock, LockError, parseLock } from "./viewer/lock.js";
import { systemDeps } from "./viewer/system.js";
import { WaczError } from "./wacz/facts.js";

const LOCK_FILE = "viewer.lock.json";
const VIEWER_DIR = "viewer";

const USAGE = `usage:
  node dist/main.js viewer fetch
  node dist/main.js viewer update vX.Y.Z
  node dist/main.js chromium args --replay <host:port>
  node dist/main.js chromium policy
  node dist/main.js check <WACZ>… --cdp <URL> --replay <host:port> [--out <folder>]
      [--tolerance <0〜765>] [--max-different <0〜1>] [--min-compared <0〜1>]
  node dist/main.js serve --cdp <URL> --replay <host:port> --wacz-origin <origin>
      [--replay-listen <host>] [--self <host>] [--control <host:port>]
      [--max-wacz-bytes <数>] [--fetch-timeout-ms <数>]
      (旗の代わりに、環境変数 FIDELITY_CDP_URL・FIDELITY_REPLAY・FIDELITY_WACZ_ORIGIN・
       FIDELITY_REPLAY_LISTEN・FIDELITY_SELF・FIDELITY_CONTROL・FIDELITY_MAX_WACZ_BYTES・
       FIDELITY_FETCH_TIMEOUT_MS。空の値は、無い物として扱う)
      FIDELITY_TOKEN (必ず要る): 頼みに要る token。旗では受けない (process の一覧に見えるため)`;

/** 打ち方が違う。 */
class UsageError extends Error {}

const isDefined = <T>(value: T | undefined): value is T => value !== undefined;

/** `host:port` を読む。 */
const parseAddress = (text: string | undefined): ReplayAddress => {
  const match = /^([^:]+):(\d+)$/.exec(text ?? "");
  if (match === null) throw new UsageError("--replay は host:port で書く");
  return { host: match[1] ?? "", port: Number(match[2]) };
};

const numberOption = (text: string | undefined, fallback: number, name: string): number => {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value)) throw new UsageError(`${name} は数で書く`);
  return value;
};

const check = async (args: readonly string[]): Promise<number> => {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      cdp: { type: "string" },
      replay: { type: "string" },
      out: { type: "string", default: "fidelity-out" },
      tolerance: { type: "string" },
      "max-different": { type: "string" },
      "min-compared": { type: "string" },
    },
  });
  if (positionals.length === 0 || values.cdp === undefined) {
    throw new UsageError("WACZ と --cdp が要る");
  }
  const address = parseAddress(values.replay);
  const thresholds: Thresholds = {
    tolerance: numberOption(values.tolerance, DEFAULT_THRESHOLDS.tolerance, "--tolerance"),
    maxDifferentRatio: numberOption(
      values["max-different"],
      DEFAULT_THRESHOLDS.maxDifferentRatio,
      "--max-different",
    ),
    minComparedRatio: numberOption(
      values["min-compared"],
      DEFAULT_THRESHOLDS.minComparedRatio,
      "--min-compared",
    ),
  };
  // 範囲の外の線は、打ち方の違い (再生を始める前に断る)
  try {
    checkThresholds(thresholds);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const out = values.out;
  await mkdir(out, { recursive: true });

  const host = await startReplayHost({ viewerDir: VIEWER_DIR, ...address });
  try {
    const replayer = await connectReplayer({
      cdpUrl: values.cdp,
      host,
      address,
      listenHost: address.host,
    });
    const entries: ReportEntry[] = [];
    let unreadable = 0;
    // 途中で止まっても (CDP が切れた など)、済んだ分の報告は残し、繋ぎは切る。報告を書けなかった訳が、
    // 止まった元の訳に取って代わらないようにする (finishRun)
    return await finishRun({
      work: async () => {
        // 外へ出られる Chromium では、1 本も再生しない
        await replayer.assertIsolated();
        const used = new Set<string>();
        for (const file of positionals) {
          const name = uniqueName(basename(file).replace(/\.wacz$/, ""), used);
          // 読めない file・読めない WACZ は、その 1 本だけを飛ばして、残りを続ける。file を読む所と
          // 確かめる所を分ける (再生の途中の誤りを、「file が読めない」と取り違えない)
          let result: CheckResult;
          try {
            const bytes = await readFile(file).catch((error: unknown) => {
              throw new WaczError(error instanceof Error ? error.message : String(error));
            });
            result = await checkWacz(new Uint8Array(bytes), replayer, thresholds);
          } catch (error) {
            if (!(error instanceof WaczError)) throw error;
            console.log(`${name}: 読めない（${error.message}）`);
            unreadable += 1;
            continue;
          }
          const folder = join(out, name);
          await mkdir(folder, { recursive: true });
          await writeFile(
            join(folder, "report.json"),
            `${JSON.stringify(result.report, null, 2)}\n`,
          );
          const pictures: ReportEntry["pictures"] = {};
          for (const kind of ["captured", "replayed", "diff"] as const) {
            const picture = result.pictures[kind];
            if (picture === undefined) continue;
            await writeFile(join(folder, `${kind}.webp`), picture);
            // `./` を頭に置く (名に `:` が在っても、scheme と読ませない)
            pictures[kind] = `./${encodeURIComponent(name)}/${kind}.webp`;
          }
          entries.push({ name, report: result.report, pictures });
          const numbers = numbersLine(result.report);
          console.log(
            `${name}: ${verdictLabel(result.report.verdict)}${numbers === "" ? "" : `・${numbers}`}`,
          );
        }
        return unreadable === 0 ? 0 : 1;
      },
      writeReport: async () => {
        await writeFile(join(out, "index.html"), renderHtml(entries));
        console.log(`報告: ${join(out, "index.html")}（${String(entries.length)} 本）`);
      },
      close: () => replayer.close(),
      warn: (line) => {
        console.error(line);
      },
    });
  } finally {
    await host.close();
  }
};

/** 既定の、制御用の待ち受けの住所 (この機械の中からだけ届く)。 */
const DEFAULT_CONTROL = "127.0.0.1:18500";
/** 既定の、WACZ の大きさの上限 (256 MiB)。 */
const DEFAULT_MAX_WACZ_BYTES = 256 * 1024 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

const serve = async (args: readonly string[]): Promise<number> => {
  const { values } = parseArgs({
    args: [...args],
    options: {
      cdp: { type: "string" },
      replay: { type: "string" },
      "replay-listen": { type: "string" },
      self: { type: "string" },
      control: { type: "string" },
      "wacz-origin": { type: "string" },
      "max-wacz-bytes": { type: "string" },
      "fetch-timeout-ms": { type: "string" },
    },
  });
  const env = (name: string): string | undefined => readEnv(process.env, name);
  const cdpUrl = values.cdp ?? env("FIDELITY_CDP_URL");
  const waczOrigin = values["wacz-origin"] ?? env("FIDELITY_WACZ_ORIGIN");
  if (cdpUrl === undefined || waczOrigin === undefined) {
    throw new UsageError("--cdp と --wacz-origin が要る");
  }
  const token = env("FIDELITY_TOKEN");
  if (token === undefined) throw new UsageError("環境変数 FIDELITY_TOKEN が要る");
  const problem = tokenProblem(token);
  if (problem !== undefined) throw new UsageError(`FIDELITY_TOKEN は、${problem}`);
  let origin: string;
  try {
    origin = new URL(waczOrigin).origin;
  } catch {
    throw new UsageError("--wacz-origin は http://host:port で書く");
  }
  if (origin !== waczOrigin.replace(/\/$/, "") || !/^https?:/.test(origin)) {
    throw new UsageError("--wacz-origin は http://host:port で書く (path を付けない)");
  }
  const replay = parseAddress(values.replay ?? env("FIDELITY_REPLAY"));
  const control = parseAddress(values.control ?? env("FIDELITY_CONTROL") ?? DEFAULT_CONTROL);
  const maxWaczBytes = numberOption(
    values["max-wacz-bytes"] ?? env("FIDELITY_MAX_WACZ_BYTES"),
    DEFAULT_MAX_WACZ_BYTES,
    "--max-wacz-bytes",
  );
  const fetchTimeoutMs = numberOption(
    values["fetch-timeout-ms"] ?? env("FIDELITY_FETCH_TIMEOUT_MS"),
    DEFAULT_FETCH_TIMEOUT_MS,
    "--fetch-timeout-ms",
  );
  if (maxWaczBytes <= 0 || fetchTimeoutMs <= 0) {
    throw new UsageError("--max-wacz-bytes と --fetch-timeout-ms は、0 より大きい数で書く");
  }
  const lock = parseLock(await readFile(LOCK_FILE, "utf8"));
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  // Chromium から見た、このサービスの住所。渡されなければ、再生用の待ち受けと同じ subnet の口を選ぶ
  const self =
    values.self ??
    env("FIDELITY_SELF") ??
    pickSelfAddress(replay.host, Object.values(networkInterfaces()).flat().filter(isDefined));
  const log = (line: string): void => {
    console.log(`${new Date().toISOString()} ${line}`);
  };
  const service = await startService({
    cdpUrl,
    replay,
    replayListen: values["replay-listen"] ?? env("FIDELITY_REPLAY_LISTEN") ?? replay.host,
    self,
    control,
    token,
    waczOrigin: origin,
    maxWaczBytes,
    fetchTimeoutMs,
    viewerDir: VIEWER_DIR,
    viewer: { tag: lock.tag, commit: lock.commit },
    build: {
      version: pkg.version,
      tag: env("FIDELITY_GIT_TAG"),
      revision: env("FIDELITY_GIT_REV"),
    },
    log,
  });
  log(
    `serve control=${control.host}:${String(service.controlPort)} replay=${replay.host}:${String(service.replayPort)} ` +
      `self=${self} viewer=${lock.tag} judge=${String(JUDGE_VERSION)}`,
  );
  // 止める合図 (container の stop) まで、待ち受け続ける
  await new Promise<void>((resolve) => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
  await service.close();
  return 0;
};

const main = async (argv: readonly string[]): Promise<number> => {
  const [group, command, tag, ...rest] = argv;
  if (group === "check") return check(argv.slice(1));
  if (group === "serve") return serve(argv.slice(1));
  if (group === "chromium" && command === "args") {
    const { values } = parseArgs({ args: argv.slice(2), options: { replay: { type: "string" } } });
    console.log(isolationArgs(parseAddress(values.replay)).join(" "));
    return 0;
  }
  if (group === "chromium" && command === "policy" && tag === undefined) {
    console.log(JSON.stringify(MANAGED_POLICY, null, 2));
    return 0;
  }
  if (group === "viewer" && command === "fetch" && tag === undefined) {
    const lock = parseLock(await readFile(LOCK_FILE, "utf8"));
    await fetchViewer(lock, VIEWER_DIR, systemDeps);
    console.log(
      `取った: capture-player ${lock.tag} (${lock.commit.slice(0, 12)}) → ${VIEWER_DIR}/`,
    );
    return 0;
  }
  if (group === "viewer" && command === "update" && tag !== undefined && rest.length === 0) {
    const lock = await makeLock(tag, systemDeps);
    await writeFile(LOCK_FILE, formatLock(lock));
    console.log(
      `書いた: ${LOCK_FILE} (capture-player ${lock.tag}・${lock.commit.slice(0, 12)})。NOTICE.md のバージョンを合わせること`,
    );
    return 0;
  }
  console.error(USAGE);
  return 2;
};

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError || (error instanceof TypeError && "code" in error)) {
    // parseArgs は、知らない旗に、code の付いた TypeError を投げる
    console.error(`${error.message}\n${USAGE}`);
    process.exitCode = 2;
  } else if (
    error instanceof ViewerRefused ||
    error instanceof LockError ||
    error instanceof ReplayError ||
    error instanceof WaczError ||
    error instanceof RangeError
  ) {
    console.error(`止めた: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
