import { describe, expect, it } from "vitest";
import { readEnv } from "../src/service/env.js";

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
