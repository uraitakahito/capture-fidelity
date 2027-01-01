/**
 * ビューアを、viewer.lock.json の固定どおりに取る・固定を作る。
 *
 * 取った物が「capture-player のその tag の build」だと言えない時は、何も置かずに止まる:
 * - 束の sha256 が、lock の値と違う
 * - 束の中の file が、ふつうの file でない・sha256 が lock の値と違う
 * - `__version` のバージョンが tag と違う・revision が tag の commit の頭と違う (7 字より短い revision も断る)
 *
 * 置く時は、隣に新しい一式を揃えてから folder ごと入れ替える。途中で落ちても、前に置いた物はそのまま残る。
 *
 * 通信 (download) と tar (extract) と git (tagCommit) は外から渡す。試験は、手元で作った束で動かす。
 */
import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  archiveName,
  archiveUrl,
  isTag,
  sourceUrl,
  VIEWER_FILES,
  type ViewerFile,
  type ViewerLock,
} from "./lock.js";

/** 取った物を置けない訳。字は、そのまま人に出す。 */
export class ViewerRefused extends Error {
  override name = "ViewerRefused";
}

export interface ViewerDeps {
  /** URL の中身を全部取る。200 でなければ投げる。 */
  download: (url: string) => Promise<Uint8Array>;
  /** 束から、名指した file だけを dir に出す。1 つでも無ければ投げる。 */
  extract: (archive: Uint8Array, names: readonly string[], dir: string) => Promise<void>;
  /** file を 1 つ写す。渡さなければ node の copyFile (試験が、途中で落ちる形を作るために差し替える)。 */
  copyFile?: (from: string, to: string) => Promise<void>;
  /** folder の名を替える。渡さなければ node の rename (同じく、試験のための差し替え)。 */
  rename?: (from: string, to: string) => Promise<void>;
}

export interface UpdateDeps extends ViewerDeps {
  /** capture-player の tag が指す commit (40 桁)。tag が無ければ undefined。 */
  tagCommit: (tag: string) => Promise<string | undefined>;
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** revision は 7 字より短ければ照らさない (短いほど、たまたま頭が合う)。 */
const MIN_REVISION = 7;

interface VersionFile {
  version: string;
  revision: string;
}

const readVersion = (bytes: Uint8Array): VersionFile => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new ViewerRefused("束の __version が JSON として読めない");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new ViewerRefused("束の __version が object でない");
  }
  const { version, revision } = parsed as Record<string, unknown>;
  if (typeof version !== "string" || typeof revision !== "string") {
    throw new ViewerRefused("束の __version に version か revision が無い");
  }
  return { version, revision };
};

/** dir に出した 6 つを読む。ふつうの file でない物 (symlink・directory) は受けない。 */
const readExtracted = async (dir: string): Promise<Record<ViewerFile, Uint8Array>> => {
  const entries: [ViewerFile, Uint8Array][] = [];
  for (const name of VIEWER_FILES) {
    const path = join(dir, name);
    const stat = await lstat(path);
    if (!stat.isFile()) throw new ViewerRefused(`束の中の ${name} が、ふつうの file でない`);
    entries.push([name, await readFile(path)]);
  }
  return Object.fromEntries(entries) as Record<ViewerFile, Uint8Array>;
};

const checkVersion = (version: VersionFile, tag: string, commit: string): void => {
  if (version.version !== tag) {
    throw new ViewerRefused(
      `束の __version のバージョンが '${version.version}' で、tag ${tag} と違う`,
    );
  }
  if (version.revision.length < MIN_REVISION || !commit.startsWith(version.revision)) {
    throw new ViewerRefused(
      `束の __version の revision '${version.revision}' が、tag ${tag} の commit ${commit.slice(0, 12)} と違う`,
    );
  }
};

const withTempDir = async <T>(work: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), "capture-fidelity-viewer-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** 置く時に使う file の操作。試験が、途中で落ちる形を作るために差し替える。 */
interface PlaceOps {
  copyFile: (from: string, to: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
}

/**
 * from の 6 つを outDir に置く。outDir の隣に新しい一式を揃えてから、folder ごと入れ替える ——
 * 写している途中で落ちても (容量が足りない など)、前に置いた物は 6 つとも残り、作りかけは消す。
 * 2 つが同時に置いても、どちらかの一式が丸ごと残る (file が混ざらない)。
 * 入れ替えも、前の物を戻すのも落ちた時は、退けた前の一式を消さずに残す。
 */
const place = async (from: string, outDir: string, ops: PlaceOps): Promise<void> => {
  const target = resolve(outDir);
  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), `.${basename(target)}.new-`));
  const previous = `${staging}.previous`;
  try {
    // mkdtemp の folder は持ち主しか読めない。置いた後は、ふつうの folder と同じに読める形にする
    await chmod(staging, 0o755);
    for (const name of VIEWER_FILES) await ops.copyFile(join(from, name), join(staging, name));

    let hadPrevious = true;
    try {
      await ops.rename(target, previous);
    } catch (error) {
      if (!isMissing(error)) throw error;
      hadPrevious = false;
    }
    try {
      await ops.rename(staging, target);
    } catch (error) {
      if (hadPrevious) {
        try {
          await ops.rename(previous, target);
        } catch {
          // 戻せなかった。退けた前の一式は消さずに残し、在り処を言う
          throw new Error(
            `新しいビューアを ${target} に置けず、前の物も戻せなかった。前の物は ${previous} に残してある`,
            { cause: error },
          );
        }
      }
      throw error;
    }
    // 入れ替えが済んだ時だけ、退けた前の一式を消す
    if (hadPrevious) await rm(previous, { recursive: true, force: true });
  } finally {
    // 入れ替えが済んでいれば、staging はもう無い (何もしない)。退けた前の一式には、ここでは触らない
    await rm(staging, { recursive: true, force: true });
  }
};

/**
 * lock が名指す束を取り、照らしてから outDir に置く (前の中身は、新しい一式と入れ替わる)。
 * 1 つでも合わなければ ViewerRefused を投げ、outDir には触らない。
 */
export const fetchViewer = async (
  lock: ViewerLock,
  outDir: string,
  deps: ViewerDeps,
): Promise<void> => {
  const archive = await deps.download(archiveUrl(lock.tag));
  const got = sha256(archive);
  if (got !== lock.archive.sha256) {
    throw new ViewerRefused(
      `束 ${lock.archive.name} の sha256 が、viewer.lock.json の値と違う (取った物: ${got})`,
    );
  }
  await withTempDir(async (tmp) => {
    await deps.extract(archive, VIEWER_FILES, tmp);
    const files = await readExtracted(tmp);
    for (const name of VIEWER_FILES) {
      if (sha256(files[name]) !== lock.files[name]) {
        throw new ViewerRefused(`束の中の ${name} の sha256 が、viewer.lock.json の値と違う`);
      }
    }
    checkVersion(readVersion(files.__version), lock.tag, lock.commit);

    await place(tmp, outDir, {
      copyFile: deps.copyFile ?? copyFile,
      rename: deps.rename ?? rename,
    });
  });
};

/**
 * tag の束から、新しい lock を作る (viewer.lock.json を替える時)。
 * ここでだけ、release に添えた `.sha256` と照らす (壊れずに届いた事の確かめ)。tag の commit は
 * capture-player の repo に訊き、束の `__version` の revision と照らす。
 */
export const makeLock = async (tag: string, deps: UpdateDeps): Promise<ViewerLock> => {
  if (!isTag(tag)) throw new ViewerRefused(`tag の形でない: '${tag}' (vX.Y.Z)`);
  const commit = await deps.tagCommit(tag);
  if (commit === undefined) throw new ViewerRefused(`capture-player に tag ${tag} が無い`);

  const archive = await deps.download(archiveUrl(tag));
  const published = Buffer.from(await deps.download(`${archiveUrl(tag)}.sha256`))
    .toString("utf8")
    .trim()
    .split(/\s+/)[0];
  const got = sha256(archive);
  if (published !== got) {
    throw new ViewerRefused(
      `束 ${archiveName(tag)} の sha256 が、release に添えた値と違う (取った物: ${got})`,
    );
  }
  return withTempDir(async (tmp) => {
    await deps.extract(archive, VIEWER_FILES, tmp);
    const files = await readExtracted(tmp);
    checkVersion(readVersion(files.__version), tag, commit);
    return {
      tag,
      commit,
      source: sourceUrl(tag),
      archive: { name: archiveName(tag), sha256: got },
      files: Object.fromEntries(VIEWER_FILES.map((name) => [name, sha256(files[name])])) as Record<
        ViewerFile,
        string
      >,
    };
  });
};
