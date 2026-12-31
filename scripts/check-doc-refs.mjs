/**
 * Verify that every page of the Starlight docs in docs-site/ exists in both
 * languages.
 *
 * English pages live in docs-site/src/content/docs/, Japanese pages in
 * docs-site/src/content/docs/ja/, under the same file name. Starlight silently
 * falls back to English for a missing Japanese page, so a half-translated site
 * builds green and nobody notices until a reader lands on the wrong language.
 * `astro build` cannot be the guard for that; this script is.
 *
 * Only page *existence* is checked, never structure. Forcing the same headings
 * on both languages makes for bad Japanese; keeping the pages in step is a
 * human job, keeping them from vanishing is this one.
 *
 * The scripts this was copied from also check `#region` snippets and `src/….ts`
 * paths written in the docs. These docs have neither, and a check with nothing
 * to check is worse than no check: it is green for ever and reads as coverage.
 *
 * Run via `pnpm run site:check` (build + this script). Exits 1 with the list of
 * problems so CI fails the pull request. To see it work: rename one page under
 * ja/ and run it again.
 */
import { readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DOCS = resolve(ROOT, "docs-site/src/content/docs");
const JA = join(DOCS, "ja");

/** Page files under `dir`, as paths relative to it (sub-folders included). */
const pagesIn = (dir) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name))
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();

const en = pagesIn(DOCS).filter((page) => !page.startsWith(`ja${sep}`));
const ja = pagesIn(JA);
const problems = [];

for (const page of en) {
  if (!ja.includes(page)) {
    problems.push(`ja/${page} is missing (the English page has no Japanese counterpart)`);
  }
}
for (const page of ja) {
  if (!en.includes(page)) {
    problems.push(`${page} is missing (ja/${page} has no English original)`);
  }
}
// Zero pages would pass both loops above without having compared anything.
if (en.length === 0) {
  problems.push(`no pages found in ${DOCS}`);
}

if (problems.length > 0) {
  console.error(`✗ doc check failed (${String(problems.length)} problem(s)):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error("\nEvery page must exist in both languages, under the same file name.");
  process.exit(1);
}

console.log(`✓ doc check passed: ${String(en.length)} page(s), each in English and Japanese`);
