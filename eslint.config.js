import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

// 手本は capture-player の eslint.config.js (型を見る規則を全部)。
export default tseslint.config(
  {
    // docs-site/ は、自分の tsconfig と依存を持つ Astro の project (ここの型を見る規則では読めない)。
    // scripts/ は、tsc の project の外の、素の Node の ESM。
    ignores: [
      "dist/**",
      "node_modules/**",
      "viewer/**",
      "coverage/**",
      "*.config.js",
      "docs-site/**",
      "scripts/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  prettier,
);
