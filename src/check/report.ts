/**
 * 再生の確かめの報告を、人が読む形にする (1 行の字と、絵を並べた HTML)。
 */
import type { CheckReport } from "./check.js";
import type { DiffersReason, UndeterminedReason, Verdict } from "./judge.js";

const UNDETERMINED: Record<UndeterminedReason, string> = {
  "no-picture": "撮った時の絵が無い",
  "picture-unreadable": "撮った時の絵を取り出せない",
  "browser-mismatch": "撮った Chromium とバージョンが違う",
  "settle-unknown": "撮った時の待ち方の記録が無い",
  "page-date-unreadable": "撮った時刻を読めない",
  "replay-failed": "再生できなかった",
  "replay-late": "再生の待ちが延びた",
  "size-mismatch": "絵の大きさが違う",
  "too-little-compared": "動く所が広い",
};

const DIFFERENT: Record<DiffersReason, string> = {
  "not-found": "ビューアが「記録に無い」と出した",
  pixels: "絵が違う",
};

/** 判定を、値の字と訳にする (`違いあり（絵が違う）`)。 */
export const verdictLabel = (verdict: Verdict): string => {
  if (verdict.verdict === "same") return "同じ";
  if (verdict.verdict === "differs") return `違いあり（${DIFFERENT[verdict.reason]}）`;
  const detail = verdict.detail === undefined ? "" : `: ${verdict.detail}`;
  return `判じられない（${UNDETERMINED[verdict.reason]}${detail}）`;
};

const percent = (ratio: number): string => `${(ratio * 100).toFixed(3)}%`;

/** 比べた数を 1 行にする。比べていなければ空。 */
export const numbersLine = (report: CheckReport): string => {
  const { numbers } = report;
  if (numbers === undefined) return "";
  return (
    `違った画素 ${String(numbers.different)}（比べた内の ${percent(numbers.differentRatio)}）・` +
    `比べられた広さ ${percent(numbers.comparedRatio)}`
  );
};

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** 報告 1 つと、その絵の置き場 (HTML から見た相対の path)。 */
export interface ReportEntry {
  name: string;
  report: CheckReport;
  pictures: { captured?: string; replayed?: string; diff?: string };
}

const pictureCell = (title: string, path: string | undefined): string =>
  path === undefined
    ? `<figure><figcaption>${title}</figcaption><p class="none">無し</p></figure>`
    : `<figure><figcaption>${title}</figcaption><a href="${escapeHtml(path)}"><img loading="lazy" src="${escapeHtml(path)}" alt="${title}"></a></figure>`;

/** 2 度以上再生した時だけ、回ごとの判定を 1 行にする。1 度なら空。 */
export const attemptsLine = ({ attempts = [] }: CheckReport): string =>
  attempts.length < 2
    ? ""
    : `再生 ${String(attempts.length)} 度: ${attempts
        .map(
          ({ verdict, differentRatio, late }) =>
            verdictLabel(verdict) +
            (differentRatio === undefined ? "" : ` ${percent(differentRatio)}`) +
            (late === true ? "・延びたので数えない" : ""),
        )
        .join(" → ")}`;

const entrySection = (entry: ReportEntry): string => {
  const { report } = entry;
  const failed = report.replay?.requests.failed ?? [];
  // 記録は在る (撮った時は誤りでない) のに、再生が誤りで返した物
  const lost = failed.filter(
    (item) => item.recordedStatus !== undefined && item.recordedStatus < 400,
  ).length;
  const facts = [
    numbersLine(report),
    report.replay === undefined
      ? "再生していない"
      : `再生の待ち: ${report.replay.settle.endedBy}（${String(report.replay.settle.waitedMs)} ms）・撮った時: ${report.replay.capturedEndedBy}`,
    attemptsLine(report),
    report.replay === undefined
      ? ""
      : `動く所 ${String(report.replay.moving.length)}・誤りで返った要求 ${String(failed.length)}（記録が在るのに返せなかった物 ${String(lost)}）・外へ出そうとした要求 ${String(report.replay.outside.length)}`,
    `Chromium: 撮った時 ${report.browser.captured ?? "読めない"}・再生 ${report.browser.replayed}`,
  ].filter((line) => line !== "");
  return `<section class="${report.verdict.verdict}">
<h2>${escapeHtml(entry.name)} — ${escapeHtml(verdictLabel(report.verdict))}</h2>
<p class="url">${escapeHtml(report.page.url)}（${escapeHtml(report.page.date)}）</p>
<ul>${facts.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
<div class="pictures">
${pictureCell("撮った時", entry.pictures.captured)}
${pictureCell("再生", entry.pictures.replayed)}
${pictureCell("違い", entry.pictures.diff)}
</div>
</section>`;
};

/** 報告を並べた HTML。絵は、相対の path で指す。 */
export const renderHtml = (entries: readonly ReportEntry[]): string => {
  const count = (verdict: Verdict["verdict"]): number =>
    entries.filter((entry) => entry.report.verdict.verdict === verdict).length;
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>再生の確かめ</title>
<style>
body { font-family: sans-serif; margin: 24px; color: #1d2733; }
section { border-left: 8px solid #999; padding: 4px 16px; margin: 24px 0; }
section.same { border-color: #2a9d8f; }
section.differs { border-color: #e63946; }
section.undetermined { border-color: #e9c46a; }
h2 { font-size: 18px; margin: 8px 0; }
.url { font-size: 13px; color: #5c6773; word-break: break-all; margin: 4px 0; }
ul { font-size: 14px; margin: 8px 0; }
.pictures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
figure { margin: 0; }
figcaption { font-size: 13px; color: #5c6773; }
img { width: 100%; border: 1px solid #ccc; }
.none { color: #999; }
</style>
</head>
<body>
<h1>再生の確かめ</h1>
<p>${String(entries.length)} 本: 同じ ${String(count("same"))}・違いあり ${String(count("differs"))}・判じられない ${String(count("undetermined"))}</p>
${entries.map(entrySection).join("\n")}
</body>
</html>
`;
};

/** 同じ名が前に出ていれば、番号を足す (`page`・`page-2`)。 */
export const uniqueName = (name: string, used: Set<string>): string => {
  let candidate = name;
  for (let n = 2; used.has(candidate); n += 1) candidate = `${name}-${String(n)}`;
  used.add(candidate);
  return candidate;
};
