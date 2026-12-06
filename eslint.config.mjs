import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // The UI layer receives data through props or server actions. It must not
    // reach into server-only modules.
    files: ["src/components/**/*.{ts,tsx}", "src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "ai",
              message:
                "UI and shared utilities must not import vendor AI SDKs. AI calls belong behind the server-only AI boundary.",
            },
          ],
          patterns: [
            {
              group: ["@/server/*", "@/features/*"],
              message:
                "Shared UI and utilities must not import server capabilities or feature slices. Pass data through props or call a server action.",
            },
            {
              group: ["ai/*", "@ai-sdk/*"],
              message:
                "UI and shared utilities must not import vendor AI SDKs. AI calls belong behind the server-only AI boundary.",
            },
          ],
        },
      ],
    },
  },
  {
    // Feature slices may compose shared code and server capabilities, but must
    // not depend on route definitions.
    files: ["src/features/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/app/*"],
              message:
                "Features must not import routes. Keep routing in src/app and expose a feature public API via index.ts.",
            },
          ],
        },
      ],
    },
  },
  {
    // The server layer stays independent of React and route definitions.
    files: ["src/server/**/*.{ts,tsx}"],
    ignores: [
      "src/server/ai/providers/gateway.ts",
      "src/server/ai/providers/fake.ts",
      "src/server/ai/runtime.ts",
      "src/server/ai/**/*.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "ai",
              message:
                "Only src/server/ai/providers/gateway.ts may import the AI SDK. Features and other server modules must use the neutral AI boundary.",
            },
          ],
          patterns: [
            {
              group: ["@/app/*", "@/components/*", "@/features/*"],
              message:
                "Server modules must not depend on UI, routes, or feature modules. Keep capabilities generic and reusable.",
            },
            {
              group: ["ai/*", "@ai-sdk/*"],
              message:
                "Only src/server/ai/providers/gateway.ts may import the AI SDK. Features and other server modules must use the neutral AI boundary.",
            },
            {
              group: ["@/server/ai/providers/*"],
              message:
                "Server modules must not import AI provider adapters directly. Use the AI invocation service/runtime boundary so governance, privacy, and budget controls cannot be bypassed.",
            },
          ],
        },
      ],
    },
  },
  {
    // The Gateway adapter is the only module that may import vendor AI SDKs.
    files: ["src/server/ai/providers/gateway.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/app/*", "@/components/*", "@/features/*"],
              message:
                "Server modules must not depend on UI, routes, or feature modules. Keep capabilities generic and reusable.",
            },
          ],
        },
      ],
    },
  },
  {
    // Features and app code cannot bypass the AI governance boundary.
    files: ["src/app/**/*.{ts,tsx}", "src/features/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "ai",
              message:
                "Feature and route code must not import vendor AI SDKs or provider adapters. Call the server AI service through approved server-only boundaries.",
            },
          ],
          patterns: [
            {
              group: ["@/app/*"],
              message:
                "Features must not import routes. Keep routing in src/app and expose a feature public API via index.ts.",
            },
            {
              group: [
                "ai/*",
                "@ai-sdk/*",
                "@/server/ai/providers/*",
                "@/server/ai/runtime",
                "@/server/ai/runtime.ts",
              ],
              message:
                "Feature and route code must not import vendor AI SDKs, provider adapters, or provider runtime factories. Call the AI invocation service through approved server-only boundaries.",
            },
          ],
        },
      ],
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
