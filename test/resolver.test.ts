import { createSocket } from "node:dgram";
import { Resolver } from "node:dns/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerTo } from "./e2e/resolver.js";

// e2e の対照の Chromium に渡す resolver。答えの形が崩れていると、対照は「引けなかった」になり、
// 守りの在る側の「引かない」と見分けが付かない。node の DNS の client に読ませて、形を見ておく。
const socket = createSocket("udp4");
const resolver = new Resolver({ timeout: 1_000, tries: 1 });

beforeAll(async () => {
  socket.on("message", (query, from) => {
    const answer = answerTo(query);
    if (answer !== undefined) socket.send(answer, from.port, from.address);
  });
  await new Promise<void>((resolve) => {
    socket.bind(0, "127.0.0.1", resolve);
  });
  const { port } = socket.address();
  resolver.setServers([`127.0.0.1:${String(port)}`]);
});

afterAll(() => {
  socket.close();
});

describe("answerTo", () => {
  it("試験の 2 つの名前に、どこにも繋がらない番地を答える (大文字小文字は分けない)", async () => {
    expect(await resolver.resolve4("example.com")).toEqual(["192.0.2.1"]);
    expect(await resolver.resolve4("Fidelity-Egress.example.test")).toEqual(["192.0.2.2"]);
  });

  it("在る名前の、番地のほかの種類は「その種類は無い」", async () => {
    await expect(resolver.resolve6("example.com")).rejects.toMatchObject({ code: "ENODATA" });
  });

  it("ほかの名前は「無い」(Chromium が自分で引く名前・下の名前・object の持ち物の名)", async () => {
    for (const name of ["update.googleapis.com", "www.example.com", "constructor"]) {
      await expect(resolver.resolve4(name)).rejects.toMatchObject({ code: "ENOTFOUND" });
    }
  });

  it("読めない物には答えない", () => {
    const header = (flags: number, questions: number): number[] => [
      0,
      1,
      flags,
      0,
      0,
      questions,
      0,
      0,
      0,
      0,
      0,
      0,
    ];
    expect(answerTo(Buffer.from([0, 1, 2]))).toBeUndefined();
    // 答え (問いでない)・問いが 0・名前の途中で終わる・名前の後に種類が無い・前の名前を指す印
    expect(answerTo(Buffer.from([...header(0x80, 1), 0, 0, 1, 0, 1]))).toBeUndefined();
    expect(answerTo(Buffer.from([...header(1, 0), 0, 0, 1, 0, 1]))).toBeUndefined();
    expect(answerTo(Buffer.from([...header(1, 1), 5, 97, 98]))).toBeUndefined();
    expect(answerTo(Buffer.from([...header(1, 1), 1, 97, 0]))).toBeUndefined();
    expect(answerTo(Buffer.from([...header(1, 1), 0xc0, 12, 0, 1, 0, 1]))).toBeUndefined();
  });
});
