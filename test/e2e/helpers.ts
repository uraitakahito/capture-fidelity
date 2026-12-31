import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inject } from "vitest";
import { startReplayHost, type ReplayHost } from "../../src/replay/host.js";
import { connectReplayer, type Replayer } from "../../src/replay/replayer.js";
import { type NetLogFindings, readNetLog } from "./net-log.js";
import { NET_LOG, type Stack, type Variant } from "./stack.js";

export const stack = (): Stack => inject("stack");

/** 見本の WACZ を読む。 */
export const fixture = async (name: string): Promise<Uint8Array> =>
  new Uint8Array(
    await readFile(fileURLToPath(new URL(`../fixtures/wacz/${name}.wacz`, import.meta.url))),
  );

/** ビューアの folder (`pnpm run viewer:fetch` が置く)。 */
const VIEWER_DIR = fileURLToPath(new URL("../../viewer", import.meta.url));
export const viewerDir = VIEWER_DIR;

/** ビューアの固定 (viewer.lock.json) の字。 */
export const viewerLock = (): Promise<string> =>
  readFile(fileURLToPath(new URL("../../viewer.lock.json", import.meta.url)), "utf8");

export const startHost = (): Promise<ReplayHost> =>
  startReplayHost({ viewerDir: VIEWER_DIR, ...stack().address });

export const connect = (host: ReplayHost, chromium: Variant): Promise<Replayer> =>
  connectReplayer({
    cdpUrl: stack().cdp[chromium],
    host,
    address: stack().address,
    listenHost: stack().address.host,
  });

/** 判定の線。1 段でも違う画素が在れば「違いあり」。 */
export const STRICT = { tolerance: 0, maxDifferentRatio: 0, minComparedRatio: 0.5 };

/** その Chromium の net-log を、container の中から読む (書きかけの所まで)。 */
export const netLogOf = async (chromium: "isolated" | "open"): Promise<NetLogFindings> => {
  const { stdout } = await promisify(execFile)(
    stack().cli,
    ["exec", stack().containers[chromium], "cat", NET_LOG],
    { maxBuffer: 512 * 1024 * 1024 },
  );
  return readNetLog(stdout);
};
