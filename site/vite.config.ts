import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@stageshow/kit": resolve(import.meta.dirname, "vendor/stageshow/index.ts"),
    },
    dedupe: ["react", "react-dom"],
  },
  build: {
    target: "es2022",
  },
});
