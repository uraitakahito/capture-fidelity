import { copyFile, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchViewer, makeLock, ViewerRefused } from "../src/viewer/fetch.js";
import { archiveUrl, VIEWER_FILES, type ViewerLock } from "../src/viewer/lock.js";
import { COMMIT, contents, fakeRelease, makeBundle, sha256, TAG } from "./helpers/archive.js";

/** 16 進の 1 字目を、別の字に替える。 */
const flip = (hex: string): string => (hex.startsWith("0") ? "1" : "0") + hex.slice(1);

let work: string;
let out: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "capture-fidelity-test-out-"));
  out = join(work, "viewer");
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

/** 前に取った物が残っている形にする。断った時に、これが消えていない事を見る。 */
const leaveOldViewer = async (): Promise<void> => {
  const { archive, lock } = await makeBundle(contents({ "ui.js": "console.log('old');" }));
  await fetchViewer(lock, out, fakeRelease(archive));
};

describe("fetchViewer", () => {
  it("lock と合う束は、6 つの file を置く", async () => {
    const { archive, lock } = await makeBundle();
    const release = fakeRelease(archive);

    await fetchViewer(lock, out, release);

    expect((await readdir(out)).sort()).toEqual([...VIEWER_FILES].sort());
    expect(await readFile(join(out, "ui.js"), "utf8")).toBe("console.log('ui');");
    // lock の値だけで照らす。release に添えた .sha256 は取りに行かない
    expect(release.requested).toEqual([archiveUrl(TAG)]);
  });

  it("前に置いた物は、新しい物に替わる", async () => {
    await leaveOldViewer();
    await writeFile(join(out, "leftover.js"), "前のバージョンにだけ在った file");
    const { archive, lock } = await makeBundle();

    await fetchViewer(lock, out, fakeRelease(archive));

    expect((await readdir(out)).sort()).toEqual([...VIEWER_FILES].sort());
    expect(await readFile(join(out, "ui.js"), "utf8")).toBe("console.log('ui');");
  });

  it("lock の束の sha256 が 1 字違えば止まる (release に添えた値が合っていても)", async () => {
    await leaveOldViewer();
    const { archive, lock } = await makeBundle();
    const pinned: ViewerLock = {
      ...lock,
      archive: { ...lock.archive, sha256: flip(lock.archive.sha256) },
    };
    // release の側は、束と、束の本当の sha256 を配っている
    const release = fakeRelease(archive, { published: sha256(archive) });

    await expect(fetchViewer(pinned, out, release)).rejects.toThrow(ViewerRefused);
    await expect(fetchViewer(pinned, out, release)).rejects.toThrow(/束 .* の sha256 が/);
    expect(await readFile(join(out, "ui.js"), "utf8")).toBe("console.log('old');");
  });

  it("束の中の file の sha256 が lock と違えば止まる", async () => {
    await leaveOldViewer();
    const { archive, lock } = await makeBundle();
    const pinned: ViewerLock = {
      ...lock,
      files: { ...lock.files, "sw.js": flip(lock.files["sw.js"]) },
    };

    await expect(fetchViewer(pinned, out, fakeRelease(archive))).rejects.toThrow(
      /sw\.js の sha256 が/,
    );
    expect(await readFile(join(out, "ui.js"), "utf8")).toBe("console.log('old');");
  });

  it("束の中の file が symlink なら止まる", async () => {
    const { archive, lock } = await makeBundle(contents(), { linked: "ui.js" });

    await expect(fetchViewer(lock, out, fakeRelease(archive))).rejects.toThrow(
      /ui\.js が、ふつうの file でない/,
    );
    await expect(readdir(out)).rejects.toThrow();
  });

  it("束の中の file が、同じ名の folder なら止まる", async () => {
    const { archive, lock } = await makeBundle(contents(), { directory: "ui.js" });

    await expect(fetchViewer(lock, out, fakeRelease(archive))).rejects.toThrow(
      /ui\.js が、ふつうの file でない/,
    );
    await expect(readdir(out)).rejects.toThrow();
  });

  it("束に名の 1 つが無ければ止まる", async () => {
    const { archive, lock } = await makeBundle(contents(), { omitted: "sw.js" });

    await expect(fetchViewer(lock, out, fakeRelease(archive))).rejects.toThrow();
    await expect(readdir(out)).rejects.toThrow();
  });

  it("束に余分な file が在っても、取り出すのも置くのも 6 つだけ", async () => {
    const { archive } = await makeBundle(contents(), { extra: "extra.js" });
    // lock の束の sha256 は、余分な file の入った束の物 (中の 6 つの sha256 は同じ)
    const { lock: plain } = await makeBundle();
    const lock: ViewerLock = { ...plain, archive: { ...plain.archive, sha256: sha256(archive) } };
    const release = fakeRelease(archive);
    const extracted: string[][] = [];
    const extract = release.extract;
    release.extract = async (bytes, names, dir) => {
      await extract(bytes, names, dir);
      extracted.push((await readdir(dir)).sort());
    };

    await fetchViewer(lock, out, release);

    expect(extracted).toEqual([[...VIEWER_FILES].sort()]);
    expect((await readdir(out)).sort()).toEqual([...VIEWER_FILES].sort());
  });

  it("置く途中で落ちても、前に置いた 6 つはそのまま残り、作りかけは残らない", async () => {
    await leaveOldViewer();
    const { archive, lock } = await makeBundle();
    const release = fakeRelease(archive);
    let copied = 0;
    release.copyFile = async (from, to) => {
      copied += 1;
      if (copied === 3) throw new Error("ENOSPC: 容量が足りない (試験が投げた)");
      await copyFile(from, to);
    };

    await expect(fetchViewer(lock, out, release)).rejects.toThrow(/ENOSPC/);

    expect((await readdir(out)).sort()).toEqual([...VIEWER_FILES].sort());
    expect(await readFile(join(out, "ui.js"), "utf8")).toBe("console.log('old');");
    expect(await readFile(join(out, "index.html"), "utf8")).toBe(contents()["index.html"]);
    // 隣に、作りかけの folder も、退けた前の folder も残っていない
    expect(await readdir(work)).toEqual(["viewer"]);
  });

  it("入れ替えが落ちたら、前に置いた物を戻す", async () => {
    await leaveOldViewer();
    const { archive, lock } = await makeBundle();
    const release = fakeRelease(archive);
    let renamed = 0;
    release.rename = async (from, to) => {
      renamed += 1;
      // 1 度目 = 前の物を退ける・2 度目 = 新しい物を置く (ここで落とす)・3 度目 = 前の物を戻す
      if (renamed === 2) throw new Error("EPERM: 置けない (試験が投げた)");
      await rename(from, to);
    };

    await expect(fetchViewer(lock, out, release)).rejects.toThrow(/EPERM/);

    expect(renamed).toBe(3);
    expect(await readFile(join(out, "ui.js"), "utf8")).toBe("console.log('old');");
    expect(await readdir(work)).toEqual(["viewer"]);
  });

  it("入れ替えも、戻すのも落ちたら、退けた前の物を消さずに残し、在り処を言う", async () => {
    await leaveOldViewer();
    const { archive, lock } = await makeBundle();
    const release = fakeRelease(archive);
    let renamed = 0;
    release.rename = async (from, to) => {
      renamed += 1;
      if (renamed >= 2) throw new Error("EPERM: 置けない (試験が投げた)");
      await rename(from, to);
    };

    await expect(fetchViewer(lock, out, release)).rejects.toThrow(
      /前の物は .*\.previous に残してある/,
    );

    const left = await readdir(work);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/\.previous$/);
    expect(await readFile(join(work, left[0]!, "ui.js"), "utf8")).toBe("console.log('old');");
  });

  it("__version のバージョンが tag と違えば止まる", async () => {
    const files = contents({
      __version: JSON.stringify({ version: "v0.0.1", revision: COMMIT.slice(0, 7) }),
    });
    const { archive, lock } = await makeBundle(files);

    await expect(fetchViewer(lock, out, fakeRelease(archive))).rejects.toThrow(
      /__version のバージョンが 'v0\.0\.1'/,
    );
  });

  it("__version の revision が tag の commit の頭と違えば止まる", async () => {
    const files = contents({
      __version: JSON.stringify({ version: TAG, revision: "fffffff" }),
    });
    const { archive, lock } = await makeBundle(files);

    await expect(fetchViewer(lock, out, fakeRelease(archive))).rejects.toThrow(
      /revision 'fffffff'/,
    );
  });

  it("__version の revision が 7 字より短ければ、頭が合っていても止まる", async () => {
    const files = contents({
      __version: JSON.stringify({ version: TAG, revision: COMMIT.slice(0, 6) }),
    });
    const { archive, lock } = await makeBundle(files);

    await expect(fetchViewer(lock, out, fakeRelease(archive))).rejects.toThrow(/revision/);
  });

  it("束が取れなければ、そのまま落ちる (置かない)", async () => {
    const { lock } = await makeBundle();
    const down = fakeRelease(new Uint8Array());
    down.download = (url) => Promise.reject(new Error(`${url} が 503 を返した`));

    await expect(fetchViewer(lock, out, down)).rejects.toThrow(/503/);
    await expect(readdir(out)).rejects.toThrow();
  });
});

describe("makeLock", () => {
  it("tag の束から、fetchViewer が通る lock を作る", async () => {
    const { archive, lock } = await makeBundle();
    const release = fakeRelease(archive);

    const made = await makeLock(TAG, release);

    expect(made).toEqual(lock);
    await fetchViewer(made, out, release);
    expect((await readdir(out)).sort()).toEqual([...VIEWER_FILES].sort());
  });

  it("release に添えた sha256 と束が違えば止まる", async () => {
    const { archive } = await makeBundle();
    const release = fakeRelease(archive, { published: flip(sha256(archive)) });

    await expect(makeLock(TAG, release)).rejects.toThrow(/release に添えた値と違う/);
  });

  it("capture-player に tag が無ければ止まる", async () => {
    const { archive } = await makeBundle();

    await expect(makeLock(TAG, fakeRelease(archive, { commit: undefined }))).rejects.toThrow(
      /tag v9\.8\.7 が無い/,
    );
  });

  it("束の __version の revision が、tag の commit と違えば止まる", async () => {
    const { archive } = await makeBundle();
    const other = "f".repeat(40);

    await expect(makeLock(TAG, fakeRelease(archive, { commit: other }))).rejects.toThrow(
      /revision/,
    );
  });

  it("束の中の file が symlink なら、lock を作らない", async () => {
    const { archive } = await makeBundle(contents(), { linked: "sw.js" });

    await expect(makeLock(TAG, fakeRelease(archive))).rejects.toThrow(
      /sw\.js が、ふつうの file でない/,
    );
  });

  it("tag の形でない字は、取りに行く前に断る", async () => {
    const { archive } = await makeBundle();
    const release = fakeRelease(archive);

    await expect(makeLock("main", release)).rejects.toThrow(/tag の形でない/);
    expect(release.requested).toEqual([]);
  });
});
