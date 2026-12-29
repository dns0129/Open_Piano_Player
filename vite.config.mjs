import { defineConfig } from "vite";
import { copyStoreAssets } from "./scripts/store-assets.mjs";
const hosted = process.env.VITE_HOSTED_SITE === "1";
export default defineConfig({
  plugins: hosted
    ? [
        {
          name: "qinban-store-assets",
          apply: "build",
          writeBundle(options) {
            return copyStoreAssets(options.dir);
          },
        },
      ]
    : [],
  worker: { format: "es" },
  server: {
    proxy: {
      "/api": `http://127.0.0.1:${Number(process.env.QINBAN_PORT) || 8792}`,
    },
  },
  build: {
    ...(hosted
      ? {
          copyPublicDir: false,
          rollupOptions: {
            input: [
              "commercial.html",
              "practice.html",
              "account.html",
              "recognition.html",
              "operations.html",
              "subscription.html",
              "privacy.html",
              "terms.html",
            ],
          },
        }
      : {}),
    target: "es2022",
    chunkSizeWarningLimit: 1600,
  },
});
