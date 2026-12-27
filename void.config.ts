import { defineConfig } from "void/config";

export default defineConfig({
  inference: { appType: "spa", outputDir: "dist" },
  worker: { compatibility_date: "2026-03-24" },
});
