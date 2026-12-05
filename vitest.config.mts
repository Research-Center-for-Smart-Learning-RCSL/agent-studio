import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Mirrors the "@/*" path of tsconfig.json so modules that import through it can be tested.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // The database tests empty the same tables, so files that share one TEST_DATABASE_URL must not run at the same time.
  test: { fileParallelism: !process.env.TEST_DATABASE_URL },
});
