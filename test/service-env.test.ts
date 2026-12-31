import { describe, expect, it } from "vitest";
import { readEnv, tokenProblem } from "../src/service/env.js";

describe("readEnv", () => {
  it("値が在れば、そのまま返す", () => {
    expect(readEnv({ A: "127.0.0.1:18500" }, "A")).toBe("127.0.0.1:18500");
  });

  it("無い・空の字・空白だけは、無い物として扱う", () => {
    expect(readEnv({}, "A")).toBeUndefined();
    expect(readEnv({ A: "" }, "A")).toBeUndefined();
    expect(readEnv({ A: "  " }, "A")).toBeUndefined();
  });
});

describe("tokenProblem", () => {
  it("見出しに載る字で 32 字以上なら使える。短い・空白や ASCII の外の字を含む物は断る", () => {
    expect(tokenProblem("a".repeat(32))).toBeUndefined();
    expect(tokenProblem("a".repeat(31))).toMatch(/32 字以上/);
    expect(tokenProblem(`${"a".repeat(32)} b`)).toMatch(/ASCII/);
    expect(tokenProblem("鍵".repeat(32))).toMatch(/ASCII/);
  });
});
