/**
 * ビューアを、viewer.lock.json の固定どおりに取る・固定を作る。
 *
 * 取った物が「capture-player のその tag の build」だと言えない時は、何も置かずに止まる:
 * - 束の sha256 が、lock の値と違う
 * - 束の中の file が、ふつうの file でない・sha256 が lock の値と違う
 * - `__version` の版が tag と違う・revision が tag の commit の頭と違う
 *
 * 通信 (download) と tar (extract) と git (tagCommit) は外から渡す。試験は、手元で作った束で動かす。
 */
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    throw new ViewerRefused(`束の __version の版が '${version.version}' で、tag ${tag} と違う`);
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

/**
 * lock が名指す束を取り、照らしてから outDir に置く (前の中身は消す)。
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

    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    for (const name of VIEWER_FILES) await cp(join(tmp, name), join(outDir, name));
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
