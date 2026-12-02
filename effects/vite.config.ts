import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// Isolated build: emits a single ES entry (island.js) plus lazily imported
// three.js chunks into ../public/assets/effects. Nothing outside the home page
// references these files.
export default defineConfig({
  // The bundle is served from /assets/effects/ by the Express static app, so the
  // module-preload helper must resolve chunk URLs under that prefix as well.
  base: "/assets/effects/",
  plugins: [tailwindcss()],
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: "../public/assets/effects",
    emptyOutDir: true,
    target: "es2019",
    minify: "esbuild",
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    reportCompressedSize: true,
    rollupOptions: {
      input: fileURLToPath(new URL("./src/island.tsx", import.meta.url)),
      output: {
        format: "es",
        entryFileNames: "island.js",
        chunkFileNames: "chunk-[name].js",
        assetFileNames: (info) =>
          String(info.name || "").endsWith(".css")
            ? "island.css"
            : "asset-[name]-[hash][extname]",
      },
    },
  },
});