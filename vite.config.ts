import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the static bundle works on root domains, GitHub Pages subpaths, or local previews.
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2022',
  },
});
