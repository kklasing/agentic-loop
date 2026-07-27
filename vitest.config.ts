import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, defaultExclude } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    // Node by default; DOM-bound tests opt in with `@vitest-environment jsdom`.
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    exclude: [...defaultExclude, ".next/**", ".sandcastle/**", ".agents/**"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
