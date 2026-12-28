import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';

// Builds the app into one self-contained HTML file, App/fiddler.html, which opens
// straight from disk. It is committed, so using the app never needs a build.
export default defineConfig({
  root: 'viewer',
  plugins: [preact(), viteSingleFile()],
  build: {
    outDir: '../App',
    emptyOutDir: true,
    rollupOptions: { input: fileURLToPath(new URL('viewer/fiddler.html', import.meta.url)) },
  },
});
