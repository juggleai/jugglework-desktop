import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = fileURLToPath(new URL('./', import.meta.url));
const src = fileURLToPath(new URL('../../../src/', import.meta.url));
const provider = fileURLToPath(new URL('./provider.ts', import.meta.url));

export default {
  root: here, base: './', publicDir: false, envDir: false,
  plugins: [{ name: 'synthetic-review-provider', enforce: 'pre', resolveId(id, importer) {
    if (id === './use-review-workspace-endpoint' && importer?.endsWith('/downloaded-review-workbench.tsx')) return provider;
  } }, react(), tailwindcss()],
  resolve: { alias: [{ find: /^@\/app\/lib\/den$/, replacement: `${src}app/lib/den.ts`,
    customResolver(real, importer) {
      return /\/(downloaded-review-workbench\.tsx|review-workbench-dispatch\.ts)$/.test(importer ?? '') ? provider : real;
    } }, { find: '@', replacement: src }] },
  build: { target: 'esnext' },
};
