/**
 * viewer.lock.json —— 再生に使うビューア (capture-player の build の成果) を、どの束にするかの固定。
 *
 * ビューアは repo に入れない (AGPL-3.0-or-later の物で、この repo は Unlicense)。代わりに、capture-player の
 * release に添えた束を、tag・commit・sha256 で名指す。束の sha256 と、中の file 1 つずつの sha256 を
 * **この repo に書いた値**と照らすので、release の側の物が後から替わっても、取り込む前に止まる
 * (release に添えた `.sha256` は、同じ所から取る値なので、壊れずに届いた事しか言わない)。
 */

/** ビューアの出どころ。release の束も、tag の commit も、ここから引く。 */
export const VIEWER_REPO = "https://github.com/uraitakahito/capture-player";

/** 束から取り出す file。capture-player の release が束に入れる 6 つ (これ以外は、入っていても出さない)。 */
export const VIEWER_FILES = [
  "index.html",
  "ui.js",
  "sw.js",
  "__version",
  "SOURCE.txt",
  "LICENSE",
] as const;

export type ViewerFile = (typeof VIEWER_FILES)[number];

export interface ViewerLock {
  /** capture-player の tag (vX.Y.Z)。 */
  tag: string;
  /** その tag が指す commit (40 桁)。 */
  commit: string;
  /** ソースの在処 (NOTICE.md が指す先と同じ)。 */
  source: string;
  archive: {
    name: string;
    sha256: string;
  };
  /** 束の中の file ごとの sha256。 */
  files: Record<ViewerFile, string>;
}

/** viewer.lock.json が読めない・形が違う。 */
export class LockError extends Error {
  override name = "LockError";
}

const TAG = /^v\d+\.\d+\.\d+$/;
const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export const isTag = (value: string): boolean => TAG.test(value);

/** その tag の束の名。capture-player の release.yml が付ける名と同じ。 */
export const archiveName = (tag: string): string => `capture-player-viewer-${tag}.tar.gz`;

/** その tag の束を取る URL。 */
export const archiveUrl = (tag: string): string =>
  `${VIEWER_REPO}/releases/download/${tag}/${archiveName(tag)}`;

/** その tag のソースの在処。 */
export const sourceUrl = (tag: string): string => `${VIEWER_REPO}/tree/${tag}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (record: Record<string, unknown>, key: string, shape: RegExp, where: string) => {
  const value = record[key];
  if (typeof value !== "string" || !shape.test(value)) {
    throw new LockError(`viewer.lock.json の ${where}${key} の形が違う`);
  }
  return value;
};

/**
 * viewer.lock.json の字を読む。欄が足りない・形が違う・tag と束の名や在処が食い違う物は受けない
 * (食い違った lock は、どの束を取るのかが 1 つに決まらない)。
 */
export const parseLock = (json: string): ViewerLock => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new LockError("viewer.lock.json が JSON として読めない");
  }
  if (!isRecord(parsed)) throw new LockError("viewer.lock.json が object でない");

  const tag = text(parsed, "tag", TAG, "");
  const commit = text(parsed, "commit", COMMIT, "");
  if (parsed["source"] !== sourceUrl(tag)) {
    throw new LockError(`viewer.lock.json の source が、tag ${tag} の在処と違う`);
  }

  const archive = parsed["archive"];
  if (!isRecord(archive)) throw new LockError("viewer.lock.json の archive が object でない");
  if (archive["name"] !== archiveName(tag)) {
    throw new LockError(`viewer.lock.json の archive.name が、tag ${tag} の束の名と違う`);
  }
  const archiveSha256 = text(archive, "sha256", SHA256, "archive.");

  const files = parsed["files"];
  if (!isRecord(files)) throw new LockError("viewer.lock.json の files が object でない");
  const extra = Object.keys(files).filter((name) => !VIEWER_FILES.includes(name as ViewerFile));
  if (extra.length > 0) {
    throw new LockError(
      `viewer.lock.json の files に、束から出さない名が在る: ${extra.join(", ")}`,
    );
  }
  const hashes = Object.fromEntries(
    VIEWER_FILES.map((name) => [name, text(files, name, SHA256, "files.")]),
  ) as Record<ViewerFile, string>;

  return {
    tag,
    commit,
    source: sourceUrl(tag),
    archive: { name: archiveName(tag), sha256: archiveSha256 },
    files: hashes,
  };
};

/** viewer.lock.json に書く字 (2 字下げ・終わりに改行)。 */
export const formatLock = (lock: ViewerLock): string => `${JSON.stringify(lock, null, 2)}\n`;
