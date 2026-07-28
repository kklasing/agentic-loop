import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

// Next 16 removed `next lint`, so ESLint is invoked directly on its flat config.
// eslint-config-next already bundles typescript-eslint, react, react-hooks,
// import and jsx-a11y, so those are not assembled by hand.
const eslintConfig = [
  {
    // The Harness and the vendored skills are out of the Gate's scope: the
    // Harness targets a different runtime, and the skills must stay
    // byte-identical to what skills-lock.json records.
    ignores: [
      ".next/**",
      "out/**",
      "coverage/**",
      ".sandcastle/**",
      ".agents/**",
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypeScript,
];

export default eslintConfig;
