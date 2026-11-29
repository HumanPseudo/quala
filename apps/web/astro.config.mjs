import { defineConfig } from "astro/config";

export default defineConfig({
  output: "static",
  server: { host: "127.0.0.1", port: 4321 },
  // Scripts siempre como archivos: la CSP de public/_headers no admite scripts en línea.
  vite: { build: { assetsInlineLimit: 0 } },
});
