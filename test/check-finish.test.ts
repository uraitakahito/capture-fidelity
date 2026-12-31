import { describe, expect, it } from "vitest";
import { finishRun } from "../src/check/finish.js";

/** 段ごとの振る舞いを決めて流し、呼ばれた順と、知らせを残す。 */
const run = async (fails: { work?: string; writeReport?: string; close?: string }) => {
  const calls: string[] = [];
  const warnings: string[] = [];
  const step =
    <T>(name: keyof typeof fails, value: T) =>
    (): Promise<T> => {
      calls.push(name);
      const message = fails[name];
      return message === undefined ? Promise.resolve(value) : Promise.reject(new Error(message));
    };
  const outcome = await finishRun({
    work: step("work", 7),
    writeReport: step("writeReport", undefined),
    close: step("close", undefined),
    warn: (line) => warnings.push(line),
  }).then(
    (value) => ({ value }),
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
  );
  return { outcome, calls, warnings };
};

describe("finishRun", () => {
  it("どれも落ちなければ、仕事の値を返す (報告を書き、繋ぎを閉じた後に)", async () => {
    expect(await run({})).toEqual({
      outcome: { value: 7 },
      calls: ["work", "writeReport", "close"],
      warnings: [],
    });
  });

  it("仕事が落ちても、報告を書き、繋ぎを閉じてから、その誤りを投げ直す", async () => {
    expect(await run({ work: "CDP が切れた" })).toEqual({
      outcome: { error: "CDP が切れた" },
      calls: ["work", "writeReport", "close"],
      warnings: [],
    });
  });

  it("仕事が落ち、報告も書けなかった時は、止まった元の訳を投げ、書けなかった訳は知らせるだけ", async () => {
    expect(await run({ work: "CDP が切れた", writeReport: "ENOSPC" })).toEqual({
      outcome: { error: "CDP が切れた" },
      calls: ["work", "writeReport", "close"],
      warnings: ["報告を書けなかった: ENOSPC"],
    });
  });

  it("報告だけが書けなかった時は、その誤りを投げる (繋ぎは閉じる)", async () => {
    expect(await run({ writeReport: "ENOSPC" })).toEqual({
      outcome: { error: "ENOSPC" },
      calls: ["work", "writeReport", "close"],
      warnings: [],
    });
  });

  it("繋ぎを閉じられなかった誤りも、先の誤りに取って代わらない", async () => {
    expect(
      await run({ work: "CDP が切れた", writeReport: "ENOSPC", close: "閉じられない" }),
    ).toEqual({
      outcome: { error: "CDP が切れた" },
      calls: ["work", "writeReport", "close"],
      warnings: ["報告を書けなかった: ENOSPC", "繋ぎを閉じられなかった: 閉じられない"],
    });
    expect((await run({ close: "閉じられない" })).outcome).toEqual({ error: "閉じられない" });
  });
});
