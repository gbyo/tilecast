// The shared components are linted with Studio's rules and type information.
import { fileURLToPath } from "node:url";
import studio from "../../apps/dashboard/eslint.config.js";

const tsconfigRootDir = fileURLToPath(
  new URL("../../apps/dashboard/", import.meta.url),
);

export default [
  { ignores: ["eslint.config.mjs"] },
  ...studio
    .filter((config) => !(config.ignores && Object.keys(config).length === 1))
    .map((config) => {
      const parserOptions = config.languageOptions?.parserOptions;
      return {
        ...config,
        files: ["src/**/*.{ts,tsx}"],
        ...(parserOptions?.project
          ? {
              languageOptions: {
                ...config.languageOptions,
                parserOptions: {
                  ...parserOptions,
                  project: ["./tsconfig.app.json"],
                  tsconfigRootDir,
                },
              },
            }
          : {}),
      };
    }),
];
