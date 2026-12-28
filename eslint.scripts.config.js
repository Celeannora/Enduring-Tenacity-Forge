import { readFileSync } from "node:fs";
import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import globals from "globals";

// Keep the CLI entry points in one place. The UI's lint rules assume browser globals.
const { files } = JSON.parse(readFileSync(new URL("./tsconfig.scripts.json", import.meta.url), "utf8"));

export default [
  {
    files,
    languageOptions: {
      parser: tsParser,
      globals: globals.node,
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      ...js.configs.recommended.rules,
      ...tsPlugin.configs.recommended.rules,
      // TypeScript checks names, including type-only references.
      "no-undef": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
];
