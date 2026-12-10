// Relative asset paths so the built ui/dist runs from file:// inside Wave desktop's
// strict CSP window and inside the Tauri app (SPEC 1).
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: "assets/app.js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
        manualChunks: undefined,
        inlineDynamicImports: true,
      },
    },
  },
  worker: { format: "es" },
});
