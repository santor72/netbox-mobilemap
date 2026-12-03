import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const opticalScheme = path.resolve(
  root,
  "../../../mobilemap/frontend/packages/optical-scheme",
);
const staticRoot = path.resolve(
  root,
  "../netbox_mobilemap/static/netbox_mobilemap",
);

export default defineConfig({
  resolve: {
    alias: {
      "@optical-scheme": opticalScheme,
    },
  },
  build: {
    outDir: staticRoot,
    emptyOutDir: false,
    cssCodeSplit: false,
    sourcemap: true,
    rollupOptions: {
      input: path.resolve(root, "src/main.ts"),
      output: {
        format: "iife",
        name: "NetboxMobileMap",
        entryFileNames: "js/map.js",
        assetFileNames: (asset) =>
          asset.name && asset.name.endsWith(".css")
            ? "css/map.css"
            : "assets/[name][extname]",
        inlineDynamicImports: true,
      },
    },
  },
});
