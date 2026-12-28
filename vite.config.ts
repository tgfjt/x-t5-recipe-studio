import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite-plus";
import { voidPlugin } from "void";

/** IBM Plex Sans JP は、行の中で文字が上に寄る。漢字の中央が行の中央に来るように、上下の余白を配り直す */
const centeredFont = {
  name: "centered-font",
  enforce: "pre" as const,
  transform: (code: string, id: string) =>
    id.includes("/@fontsource/ibm-plex-sans-jp/")
      ? code.replaceAll("font-style: normal;", "font-style: normal; ascent-override: 112%; descent-override: 38%;")
      : null,
};

export default defineConfig({
  // GitHub Pages では、リポジトリの名前が付いた場所で動く
  base: process.env.SITE_BASE ?? "/",
  lint: {
    options: { typeAware: true, typeCheck: true },
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [...cloudflare.ignorePatterns, "**/dist/**", "**/.void/**", "**/.wrangler/**", "**/.cloudflare/**"],
    rules: {
      // どれも書き方の好みの規則。PTP のバイト列、色の表、外から来た JSON では、値を確かめたうえで型を狭める
      "@nkzw/no-instanceof": "off",
      "typescript/no-unsafe-type-assertion": "off",
      "quality/no-chained-type-assertions": "off",
      "quality/no-unsafe-dictionary-type": "off",
      "no-promise-executor-return": "off",
      "unicorn/consistent-function-scoping": "off",
    },
    overrides: [
      {
        files: ["tests/**", "scripts/**"],
        rules: {
          "no-console": "off",
          curly: "off",
          "quality/no-array-filter-map": "off",
          "typescript/unbound-method": "off",
        },
      },
      {
        files: ["**/*.svelte"],
        rules: {
          "no-undef": "off",
          "prefer-const": "off",
          "unicorn/consistent-function-scoping": "off",
        },
      },
    ],
  },
  fmt: {
    printWidth: 120,
    ignorePatterns: [".void/**", "dist/**", "**/*.md", "public/**"],
  },
  worker: { format: "es" },
  // LibRaw は自分の Worker を import.meta.url から探すので、事前のまとめに入れない
  optimizeDeps: { exclude: ["libraw-wasm-nothread"] },
  plugins: [centeredFont, voidPlugin(), svelte()],
});
