// eslint.config.mjs — R3-1082: ESLint 9 with only the shared type-aware rules
// (implementation_standards R17's mechanical half), spread from their one home in
// verify-checks; no rule name is spelled here. A general lint config is a separate
// decision.
//
// `npm run lint` is `eslint --max-warnings 0`; the scope lives here: src/, the
// tsconfig include. Today's violations are in eslint-suppressions.json, which may
// only shrink: `npx eslint --prune-suppressions` after fixing one.

import ts from 'typescript-eslint';
import { typeAwareRules } from '@immediately-run/verify-checks/eslint-type-aware';

export default [
  {
    // ESLint lints JavaScript unless told otherwise; scripts/ and test/ are out of scope.
    name: 'global-ignores',
    ignores: ['**/*.{js,cjs,mjs}'],
  },
  {
    name: 'type-aware (R3-1082)',
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: ts.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    // Older `eslint-disable` comments name rules this config does not run, so they are
    // not reported as unused. One names a plugin that is not installed, and ESLint
    // rejects a directive for a rule it cannot find, hence the empty definition.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: {
      '@typescript-eslint': ts.plugin,
      'react-hooks': { rules: { 'exhaustive-deps': { create: () => ({}) } } },
    },
    rules: { ...typeAwareRules },
  },
];
