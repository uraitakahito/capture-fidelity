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
});
