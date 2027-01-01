import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  archiveName,
  archiveUrl,
  formatLock,
  LockError,
  parseLock,
  sourceUrl,
  VIEWER_FILES,
} from "../src/viewer/lock.js";
import { makeBundle } from "./helpers/archive.js";

/** lock を object にして 1 か所だけ替え、字に戻す。 */
const altered = async (change: (lock: Record<string, unknown>) => void): Promise<string> => {
  const { lock } = await makeBundle();
  const copy = JSON.parse(formatLock(lock)) as Record<string, unknown>;
  change(copy);
  return JSON.stringify(copy);
};

describe("parseLock", () => {
  it("formatLock が書いた字を、同じ lock に読み戻す", async () => {
    const { lock } = await makeBundle();

    expect(parseLock(formatLock(lock))).toEqual(lock);
  });

  it("repo に置いた viewer.lock.json を読める", async () => {
    const lock = parseLock(await readFile("viewer.lock.json", "utf8"));

    expect(lock.archive.name).toBe(archiveName(lock.tag));
    expect(lock.source).toBe(sourceUrl(lock.tag));
    expect(Object.keys(lock.files).sort()).toEqual([...VIEWER_FILES].sort());
  });

  it("NOTICE.md のバージョンは、viewer.lock.json の tag と同じ", async () => {
    const lock = parseLock(await readFile("viewer.lock.json", "utf8"));
    const notice = await readFile("NOTICE.md", "utf8");

    expect(notice).toContain(`| capture-player | ${lock.tag} |`);
    expect(notice).toContain(`<${lock.source}>`);
  });

  it("JSON でない字は断る", () => {
    expect(() => parseLock("{")).toThrow(LockError);
  });

  it("tag が vX.Y.Z の形でなければ断る", async () => {
    const json = await altered((lock) => {
      lock["tag"] = "main";
    });

    expect(() => parseLock(json)).toThrow(/tag の形が違う/);
  });

  it("commit が 40 桁でなければ断る", async () => {
    const json = await altered((lock) => {
      lock["commit"] = "0123456";
    });

    expect(() => parseLock(json)).toThrow(/commit の形が違う/);
  });

  it("束の名が tag と食い違えば断る", async () => {
    const json = await altered((lock) => {
      (lock["archive"] as Record<string, unknown>)["name"] = archiveName("v0.0.1");
    });

    expect(() => parseLock(json)).toThrow(/archive\.name が/);
  });

  it("source が tag の在処と食い違えば断る", async () => {
    const json = await altered((lock) => {
      lock["source"] = sourceUrl("v0.0.1");
    });

    expect(() => parseLock(json)).toThrow(/source が/);
  });

  it("file の sha256 が 1 つ欠けていれば断る", async () => {
    const json = await altered((lock) => {
      delete (lock["files"] as Record<string, unknown>)["sw.js"];
    });

    expect(() => parseLock(json)).toThrow(/files\.sw\.js の形が違う/);
  });

  it("束から出さない名が files に在れば断る", async () => {
    const json = await altered((lock) => {
      (lock["files"] as Record<string, unknown>)["extra.js"] = "0".repeat(64);
    });

    expect(() => parseLock(json)).toThrow(/束から出さない名/);
  });
});

describe("archiveUrl", () => {
  it("capture-player の release の束を指す", () => {
    expect(archiveUrl("v0.14.0")).toBe(
      "https://github.com/uraitakahito/capture-player/releases/download/v0.14.0/capture-player-viewer-v0.14.0.tar.gz",
    );
  });
});
