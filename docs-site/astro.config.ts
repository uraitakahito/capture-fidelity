import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { satteri } from "@astrojs/markdown-satteri";
import hastRebaseLinks from "./src/plugins/hast-rebase-links";

const BASE = "/capture-fidelity";

export default defineConfig({
  site: "https://uraitakahito.github.io",
  base: BASE,
  integrations: [
    starlight({
      title: "capture-fidelity",
      // Keep code tokens inside reference tables on one line (options,
      // environment variables, error words).
      customCss: ["./src/styles/tables.css"],
      // English is the root locale (no prefix); Japanese lives under /ja/.
      // An untranslated ja page falls back to English automatically, which is
      // why scripts/check-doc-refs.mjs checks that every page has both.
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        ja: { label: "日本語", lang: "ja" },
      },
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/uraitakahito/capture-fidelity",
        },
      ],
      // Every entry carries a `ja` translation. Starlight localises pages but
      // not navigation, so without these the Japanese docs are translated
      // pages hanging off an English index.
      sidebar: [
        { label: "Overview", translations: { ja: "概要" }, slug: "index" },
        { label: "Checking by command", translations: { ja: "命令で確かめる" }, slug: "check" },
        { label: "The service", translations: { ja: "サービス" }, slug: "service" },
        { label: "Isolation", translations: { ja: "外へ出られない形" }, slug: "isolation" },
        { label: "Thresholds", translations: { ja: "判定の線" }, slug: "thresholds" },
        { label: "Development", translations: { ja: "開発" }, slug: "development" },
      ],
    }),
  ],
  markdown: {
    // Astro 7 の既定の processor。古い remarkPlugins / rehypePlugins は
    // @astrojs/markdown-remark (unified) を求めるので、そちらは使わない。
    processor: satteri({
      hastPlugins: [hastRebaseLinks],
    }),
  },
});
