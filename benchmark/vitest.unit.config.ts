import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@akho\/contracts$/,
        replacement: resolve(import.meta.dirname, "../contracts/index.ts"),
      },
      {
        find: /^@akho\/contracts\/(.*)$/,
        replacement: resolve(import.meta.dirname, "../contracts/$1"),
      },
    ],
  },
  test: {
    include: ["benchmark/*.test.ts"],
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/util/test/setupTests.ts",
  },
});
