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
 * When the site has been built, it also checks that the links in the body of the
 * built Japanese pages stay under /ja/ (see below).
 *
 * The scripts this was copied from also check `#region` snippets and `src/….ts`
 * paths written in the docs. These docs have neither, and a check with nothing
 * to check is worse than no check: it is green for ever and reads as coverage.
 *
 * Run via `pnpm run site:check` (build + this script). Exits 1 with the list of
 * problems so CI fails the pull request. To see it work: rename one page under
 * ja/ and run it again.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
// In the built site, a link in the body of a page must stay inside the site
// (/capture-fidelity/…), and in a Japanese page it must stay in Japanese. The
// plugin that rewrites body links (docs-site/src/plugins/hast-rebase-links.ts)
// learns the page's language from a value that is not part of a documented API; if
// that value stops arriving, Japanese pages quietly link to the English ones.
//
// `pnpm run site:check` builds the site and passes --built, so there a missing
// docs-site/dist is a problem. Without the flag the built pages are checked only
// when they are there, and the last line says whether they were.
//
// Trying out a change to that plugin by hand: Astro keeps the rendered pages, so
// remove docs-site/node_modules/.astro before building, or the old HTML is reused.
const DIST = resolve(ROOT, "docs-site/dist");
const BASE = "/capture-fidelity/";
const built = existsSync(join(DIST, "ja"));
if (built) {
  const pageNames = new Set(
    en.map((page) => page.replace(/\.mdx?$/, "").replace(/(^|\/)index$/, "")),
  );
  const htmlFiles = readdirSync(DIST, { withFileTypes: true, recursive: true }).filter(
    (entry) => entry.isFile() && entry.name === "index.html",
  );
  let japanesePageLinks = 0;
  for (const entry of htmlFiles) {
    const file = relative(DIST, join(entry.parentPath, entry.name));
    const japanese = file.startsWith(`ja${sep}`);
    const html = readFileSync(join(DIST, file), "utf8");
    // The text of the page only. The previous/next links in the footer after it are
    // Starlight's own, and right whatever the plugin does.
    const start = html.indexOf('class="sl-markdown-content"');
    const end = html.indexOf("<footer", start);
    if (start < 0 || end < 0) {
      problems.push(`${file}: the text of the page was not found (did Starlight's markup change?)`);
      continue;
    }
    for (const [, href] of html.slice(start, end).matchAll(/href="(\/[^"#]*)/g)) {
      if (!href.startsWith(BASE)) {
        problems.push(`${file} links to ${href} (outside ${BASE}, a 404 once published)`);
        continue;
      }
      if (!japanese) continue;
      const target = href.slice(BASE.length).replace(/\/$/, "");
      if (pageNames.has(target)) {
        problems.push(
          `${file} links to ${href} (a Japanese page must link to ${BASE}ja/${target})`,
        );
      }
      if (target === "ja" || pageNames.has(target.replace(/^ja\//, ""))) japanesePageLinks += 1;
    }
  }
  if (japanesePageLinks === 0) {
    problems.push("no link to a page was found in the built Japanese pages: nothing was checked");
  }
} else if (process.argv.includes("--built")) {
  problems.push("docs-site/dist/ja is missing: the built pages were not checked");
}

// Zero pages would pass both loops above without having compared anything.
if (en.length === 0) {
  problems.push(`no pages found in ${DOCS}`);
}

if (problems.length > 0) {
  console.error(`✗ doc check failed (${String(problems.length)} problem(s)):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    "\nEvery page must exist in both languages, under the same file name. Links must stay inside the site, and a Japanese page must link to Japanese pages.",
  );
  process.exit(1);
}

console.log(
  `✓ doc check passed: ${String(en.length)} page(s), each in English and Japanese; ` +
    (built ? "links in the built pages checked" : "built pages not checked (no docs-site/dist/ja)"),
);
