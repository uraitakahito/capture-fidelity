import { describe, expect, it } from "vitest";
import type { CheckReport } from "../src/check/check.js";
import { JUDGE_VERSION, type Verdict } from "../src/check/judge.js";
import {
  attemptsLine,
  numbersLine,
  renderHtml,
  uniqueName,
  verdictLabel,
} from "../src/check/report.js";

const report = (verdict: Verdict, overrides: Partial<CheckReport> = {}): CheckReport => ({
  judgeVersion: JUDGE_VERSION,
  thresholds: { tolerance: 0, maxDifferentRatio: 0, minComparedRatio: 0.5 },
  page: { url: "http://fixtures.test:8080/plain-html", date: "2026-12-26T18:35:33.655Z" },
  browser: { captured: "Chrome/156.0.8078.79", replayed: "Chrome/156.0.8078.79" },
  verdict,
  ...overrides,
});

describe("verdictLabel", () => {
  it("値の字は「同じ」「違いあり」「判じられない」", () => {
    expect(verdictLabel({ verdict: "same" })).toBe("同じ");
    expect(verdictLabel({ verdict: "differs", reason: "pixels" })).toBe("違いあり（絵が違う）");
    expect(verdictLabel({ verdict: "undetermined", reason: "too-little-compared" })).toBe(
      "判じられない（動く所が広い）",
    );
    expect(verdictLabel({ verdict: "undetermined", reason: "browser-mismatch" })).toBe(
      "判じられない（撮った Chromium とバージョンが違う）",
    );
  });

  it("判じられない訳に、細かい訳が在れば添える", () => {
    expect(
      verdictLabel({ verdict: "undetermined", reason: "no-picture", detail: "withheld" }),
    ).toBe("判じられない（撮った時の絵が無い: withheld）");
  });
});

describe("numbersLine", () => {
  it("比べた数を 1 行にする", () => {
    const line = numbersLine(
      report(
        { verdict: "differs", reason: "pixels" },
        {
          numbers: {
            total: 1000,
            compared: 500,
            different: 25,
            comparedRatio: 0.5,
            differentRatio: 0.05,
            rows: { top: 0, bottom: 9 },
          },
        },
      ),
    );

    expect(line).toBe("違った画素 25（比べた内の 5.000%）・比べられた広さ 50.000%");
  });

  it("比べていなければ空", () => {
    expect(numbersLine(report({ verdict: "undetermined", reason: "no-picture" }))).toBe("");
  });
});

describe("attemptsLine", () => {
  const first = {
    verdict: { verdict: "differs", reason: "pixels" } as const,
    differentRatio: 0.35,
  };

  it("2 度再生した時は、回ごとの判定を並べる", () => {
    expect(
      attemptsLine(
        report({ verdict: "same" }, { attempts: [first, { verdict: { verdict: "same" } }] }),
      ),
    ).toBe("再生 2 度: 違いあり（絵が違う） 35.000% → 同じ");
  });

  it("待ちが延びて数えなかった回は、そう書く", () => {
    expect(
      attemptsLine(
        report(
          { verdict: "same" },
          {
            attempts: [
              { ...first, late: true },
              { verdict: { verdict: "same" }, late: false },
            ],
          },
        ),
      ),
    ).toBe("再生 2 度: 違いあり（絵が違う） 35.000%・延びたので数えない → 同じ");
  });

  it("1 度なら空", () => {
    expect(attemptsLine(report(first.verdict, { attempts: [first] }))).toBe("");
    expect(attemptsLine(report({ verdict: "undetermined", reason: "no-picture" }))).toBe("");
  });
});

describe("renderHtml", () => {
  it("判定ごとの数と、報告ごとの節を出す", () => {
    const html = renderHtml([
      {
        name: "a",
        report: report({ verdict: "same" }),
        pictures: { captured: "a/captured.webp" },
      },
      { name: "b", report: report({ verdict: "differs", reason: "pixels" }), pictures: {} },
      {
        name: "c",
        report: report({ verdict: "undetermined", reason: "no-picture" }),
        pictures: {},
      },
      { name: "d", report: report({ verdict: "same" }), pictures: {} },
    ]);

    expect(html).toContain("4 本: 同じ 2・違いあり 1・判じられない 1");
    expect(html).toContain('<section class="same">');
    expect(html).toContain('<section class="differs">');
    expect(html).toContain('<section class="undetermined">');
    expect(html).toContain('src="a/captured.webp"');
    expect(html).toContain("再生していない");
  });

  it("ページの URL と名の中の字は、HTML の字として出す (tag として効かせない)", () => {
    const html = renderHtml([
      {
        name: "<b>name</b>",
        report: report(
          { verdict: "same" },
          { page: { url: 'http://x.test/?a=1&b="<script>alert(1)</script>', date: "d" } },
        ),
        pictures: { captured: 'x"><script>alert(2)</script>.webp' },
      },
    ]);

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>name</b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;name&lt;/b&gt;");
  });
});

describe("uniqueName", () => {
  it("同じ名が前に出ていれば、番号を足す (後の報告が、前の報告を上書きしない)", () => {
    const used = new Set<string>();

    expect(uniqueName("page", used)).toBe("page");
    expect(uniqueName("page", used)).toBe("page-2");
    expect(uniqueName("page", used)).toBe("page-3");
    expect(uniqueName("other", used)).toBe("other");
    // 足した番号の名が、後から来た名と重なっても、上書きしない
    expect(uniqueName("page-2", used)).toBe("page-2-2");
  });
});
