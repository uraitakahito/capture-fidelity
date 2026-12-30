/**
 * 試験で使う、作り物のビューアの束。capture-player の release の束と同じ形 (6 つの file の tar.gz) を、
 * 一時の folder から tar で作る。通信はしない。
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { UpdateDeps } from "../../src/viewer/fetch.js";
import {
  archiveName,
  archiveUrl,
  sourceUrl,
  VIEWER_FILES,
  type ViewerFile,
  type ViewerLock,
} from "../../src/viewer/lock.js";
import { systemDeps } from "../../src/viewer/system.js";

const run = promisify(execFile);

export const TAG = "v9.8.7";
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** 束に入れる 6 つの中身。`__version` は、tag と commit の頭 7 字を言う。 */
export const contents = (
  overrides: Partial<Record<ViewerFile, string>> = {},
): Record<ViewerFile, string> => ({
  "index.html": "<!doctype html><title>viewer</title>",
  "ui.js": "console.log('ui');",
  "sw.js": "console.log('sw');",
  __version: JSON.stringify({ version: TAG, revision: COMMIT.slice(0, 7) }),
  "SOURCE.txt": `source: ${sourceUrl(TAG)}\n`,
  LICENSE: "AGPL-3.0-or-later (作り物)\n",
  ...overrides,
});

export interface Bundle {
  archive: Uint8Array;
  lock: ViewerLock;
}

export interface BundleShape {
  /** その file を、ふつうの file でなく symlink にする (中身は同じ)。 */
  linked?: ViewerFile;
  /** その file を、同じ名の folder にする (中に file が 1 つ在る)。 */
  directory?: ViewerFile;
  /** その file を、束に入れない。 */
  omitted?: ViewerFile;
  /** 6 つのほかに、この名の file を束に足す。 */
  extra?: string;
}

/** 束を作る。`shape` で、取り込みが断る形・余分な物の入った形にできる。lock は `files` の中身から作る。 */
export const makeBundle = async (
  files: Record<ViewerFile, string> = contents(),
  shape: BundleShape = {},
): Promise<Bundle> => {
  const dir = await mkdtemp(join(tmpdir(), "capture-fidelity-test-bundle-"));
  try {
    const members: string[] = [];
    for (const name of VIEWER_FILES) {
      if (name === shape.omitted) continue;
      members.push(name);
      if (name === shape.linked) {
        await writeFile(join(dir, `${name}.real`), files[name]);
        await symlink(`${name}.real`, join(dir, name));
      } else if (name === shape.directory) {
        await mkdir(join(dir, name));
        await writeFile(join(dir, name, "inside.js"), files[name]);
      } else {
        await writeFile(join(dir, name), files[name]);
      }
    }
    if (shape.extra !== undefined) {
      await writeFile(join(dir, shape.extra), "束に余分に入っていた file");
      members.push(shape.extra);
    }
    const out = join(dir, "bundle.tar.gz");
    await run("tar", ["-czf", out, "-C", dir, ...members]);
    const archive = new Uint8Array(await readFile(out));
    return {
      archive,
      lock: {
        tag: TAG,
        commit: COMMIT,
        source: sourceUrl(TAG),
        archive: { name: archiveName(TAG), sha256: sha256(archive) },
        files: Object.fromEntries(
          VIEWER_FILES.map((name) => [name, sha256(Buffer.from(files[name]))]),
        ) as Record<ViewerFile, string>,
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/**
 * 作り物の release。束と、隣の `.sha256` (既定は束の本当の値) を返す。tar は本物を使う。
 * `requested` に、取りに行った URL が順に残る。
 */
export const fakeRelease = (
  archive: Uint8Array,
  options: { published?: string; commit?: string | undefined } = {},
): UpdateDeps & { requested: string[] } => {
  const requested: string[] = [];
  const published = options.published ?? sha256(archive);
  return {
    requested,
    download: (url) => {
      requested.push(url);
      if (url === archiveUrl(TAG)) return Promise.resolve(archive);
      if (url === `${archiveUrl(TAG)}.sha256`) {
        return Promise.resolve(new Uint8Array(Buffer.from(`${published}  ${archiveName(TAG)}\n`)));
      }
      return Promise.reject(new Error(`${url} が 404 を返した`));
    },
    extract: systemDeps.extract,
    tagCommit: () => Promise.resolve("commit" in options ? options.commit : COMMIT),
  };
};
