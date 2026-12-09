import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/hub/**/*.test.ts", "apps/web/src/**/*.test.ts", "apps/ios/src/**/*.test.ts"],
    environment: "node",
  },
});
