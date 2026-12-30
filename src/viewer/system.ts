/**
 * ビューアを取る時の、外の物 (通信・tar・git) の本物。試験は、これを使わずに差し替える。
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { UpdateDeps } from "./fetch.js";
import { VIEWER_REPO } from "./lock.js";

const run = promisify(execFile);

/** 1 つの URL を取る時間の上限。束は 1 MB に満たない。 */
const DOWNLOAD_TIMEOUT_MS = 60_000;

const download = async (url: string): Promise<Uint8Array> => {
  // release の束は、GitHub が別の host へ転送して配る (fetch の既定で従う)。
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} が ${String(response.status)} を返した`);
  return new Uint8Array(await response.arrayBuffer());
};

const extract = async (
  archive: Uint8Array,
  names: readonly string[],
  dir: string,
): Promise<void> => {
  const holder = await mkdtemp(join(tmpdir(), "capture-fidelity-archive-"));
  try {
    const file = join(holder, "viewer.tar.gz");
    await writeFile(file, archive);
    // 名を挙げて取り出す (1 つでも無ければ tar が落ちる。ほかの物が入っていても出さない)
    await run("tar", ["-xzf", file, "-C", dir, ...names]);
  } finally {
    await rm(holder, { recursive: true, force: true });
  }
};

const tagCommit = async (tag: string): Promise<string | undefined> => {
  // 注釈つきの tag は `refs/tags/<tag>^{}` が指す先の commit を返す。並べ替えて、在ればそちらを取る。
  const { stdout } = await run("git", [
    "ls-remote",
    `${VIEWER_REPO}.git`,
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  ]);
  const lines = stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split("\t"))
    .sort(([, a = ""], [, b = ""]) => a.localeCompare(b));
  return lines.at(-1)?.[0];
};

export const systemDeps: UpdateDeps = { download, extract, tagCommit };
