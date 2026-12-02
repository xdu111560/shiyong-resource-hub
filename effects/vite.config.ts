import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// Isolated build: emits ES entries into ../public/assets/effects.
// - island.js  首页：Squiggly Text 与 Background Cubes Grid（按需 import three/motion）
// - welcome.js 新身份首次欢迎：只由 /assets/welcome.js 在欢迎条件成立时动态 import
// 其它页面与后台都不引用这些文件，React 不会进入默认加载路径。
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
    // island.js 与 welcome.js 都是被动态 import() 的模块入口，必须保留 named export，
    // 否则 Rollup 会按「纯副作用入口」把 mountWelcome 摇掉。
    rollupOptions: {
      preserveEntrySignatures: "strict",
      input: {
        island: fileURLToPath(new URL("./src/island.tsx", import.meta.url)),
        welcome: fileURLToPath(new URL("./src/welcome.tsx", import.meta.url)),
      },
      output: {
        format: "es",
        entryFileNames: "[name].js",
        chunkFileNames: "chunk-[name].js",
        assetFileNames: (info) =>
          String(info.name || "").endsWith(".css")
            ? "island.css"
            : "asset-[name]-[hash][extname]",
      },
    },
  },
});