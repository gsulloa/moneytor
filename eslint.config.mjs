import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const MSG =
  "Los scripts (bank-sync, receipts-sync) corren fuera de Next: no importes server-only, src/server/* ni getDb(); usa scripts/bank-sync/core/db.ts y repo.ts.";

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
              group: ["server-only", "@/*", "**/src/server/*"],
              message: MSG,
            },
            // src/db/schema.ts sí se permite; getDb() (src/db/index.ts) no.
            { regex: "/src/db(/index(\\.ts)?)?$", message: MSG },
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
