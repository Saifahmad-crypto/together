export default [
  {
    ignores: ['dist/**', '.astro/**', '.vercel/**', '.cloudflare/**', 'node_modules/**'],
  },
  {
    files: ['src/**/*.{js,mjs}'],
    rules: {
      'no-unused-vars': 'warn',
      'no-undef': 'off',
    },
  },
];
