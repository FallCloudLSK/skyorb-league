import { defineConfig } from 'vite';

// base './' lets the build run from any GitHub Pages sub-path (user.github.io/skyorb-league/)
export default defineConfig({
  base: './',
  build: { target: 'es2020', chunkSizeWarningLimit: 1200 },
});
