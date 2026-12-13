import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { cli: "src/adapters/cli/main.ts" },
  format: "esm",
  platform: "node",
  target: "node24",
  clean: true,
});
