/**
 * 命令の入口。今は、ビューアを取る 2 つだけ:
 *
 *   node dist/main.js viewer fetch            viewer.lock.json の固定どおりに取り、viewer/ に置く
 *   node dist/main.js viewer update vX.Y.Z    その tag の束から、viewer.lock.json を作り直す
 *
 * どちらも、打った folder の viewer.lock.json と viewer/ を使う。
 * 終わりの値: 0 = 済んだ・1 = 断った (訳を出す)・2 = 打ち方が違う。
 */
import { readFile, writeFile } from "node:fs/promises";
import { fetchViewer, makeLock, ViewerRefused } from "./viewer/fetch.js";
import { formatLock, LockError, parseLock } from "./viewer/lock.js";
import { systemDeps } from "./viewer/system.js";

const LOCK_FILE = "viewer.lock.json";
const VIEWER_DIR = "viewer";

const USAGE = `usage:
  node dist/main.js viewer fetch
  node dist/main.js viewer update vX.Y.Z`;

const main = async (argv: readonly string[]): Promise<number> => {
  const [group, command, tag, ...rest] = argv;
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
      `書いた: ${LOCK_FILE} (capture-player ${lock.tag}・${lock.commit.slice(0, 12)})。NOTICE.md の版を合わせること`,
    );
    return 0;
  }
  console.error(USAGE);
  return 2;
};

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof ViewerRefused || error instanceof LockError) {
    console.error(`止めた: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
