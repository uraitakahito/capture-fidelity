import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);

describe("repo の無視の型", () => {
  // `.gitignore` に `viewer` と書いて、`src/viewer/` ごと無視した事が在る (根の `/viewer` だけを無視する)。
  // 無視された file は、`git add` が黙って落とし、prettier も見ない。
  it("src と test の下に、git が無視する file は無い", async () => {
    const { stdout } = await run("git", [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--",
      "src",
      "test",
    ]);

    expect(stdout).toBe("");
  });

  // 上の検査は、もう追跡している file を見ない (新しい checkout では、無視の型が戻っても空になる)。
  // これから足す file の名で、無視されるか・されないかを直に訊く (--no-index は、追跡の有無を見ない)。
  const ignored = async (path: string): Promise<boolean> => {
    try {
      await run("git", ["check-ignore", "--no-index", "--quiet", path]);
      return true;
    } catch (error) {
      // 無視されない時は 1 で終わる。ほかの値は、git が動かなかった
      if (error instanceof Error && "code" in error && error.code === 1) return false;
      throw error;
    }
  };

  it("src/viewer の下に足す file は、無視されない", async () => {
    expect(await ignored("src/viewer/new-file.ts")).toBe(false);
    expect(await ignored("test/viewer/new-file.test.ts")).toBe(false);
  });

  it("根の viewer の下 (取ったビューアの置き場) は、無視される", async () => {
    expect(await ignored("viewer/index.html")).toBe(true);
  });
});

describe("NOTICE の、image に入る物のバージョン", () => {
  // image は、sharp が読み込む libvips の束 (LGPL) を配る。NOTICE は、その source の在り処をバージョンつきで指す。
  // 依存を上げた時に、NOTICE のバージョンが置いて行かれないように、lock のバージョンと照らす。
  it("libvips の束のバージョンと source の在り処が、pnpm-lock.yaml のバージョンと合う", async () => {
    const lock = await readFile("pnpm-lock.yaml", "utf8");
    const versions = new Set(
      [...lock.matchAll(/'@img\/sharp-libvips-[a-z0-9-]+@(\d+\.\d+\.\d+)'/g)].map(
        (match) => match[1],
      ),
    );
    const notice = await readFile("NOTICE.md", "utf8");

    expect([...versions]).toHaveLength(1);
    const [version] = versions;
    // 表の行: 包みの名・バージョン・source の在り処
    expect(notice).toMatch(
      new RegExp(
        `sharp-libvips-<platform>\`\\s*\\|\\s*${(version ?? "").replaceAll(".", "\\.")}\\s*\\|`,
      ),
    );
    expect(notice).toContain(`https://github.com/lovell/sharp-libvips/tree/v${version ?? ""}`);
  });
});
