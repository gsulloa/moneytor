import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["scripts/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "server-only",
                "@/*",
                "**/src/server/*",
                "**/src/db/index",
                "**/src/db/index.ts",
                "**/src/db",
              ],
              message:
                "Los scripts de bank-sync corren fuera de Next: no importes server-only, src/server/* ni getDb(); usa scripts/bank-sync/core/db.ts y repo.ts.",
            },
          ],
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
