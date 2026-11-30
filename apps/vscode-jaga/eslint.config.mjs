export default [
  { ignores: ["dist/**", "out/**", "node_modules/**"] },
  {
    files: ["esbuild.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "commonjs" },
    rules: { "no-unused-vars": ["error", { args: "none" }] },
  },
];
