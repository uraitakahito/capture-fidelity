import { execFile } from "node:child_process";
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
