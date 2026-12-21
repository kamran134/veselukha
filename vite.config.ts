import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const SERVER = 'http://localhost:3000';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: { outDir: '../dist/client', emptyOutDir: true, target: ['es2020', 'safari14', 'chrome87', 'firefox78'] },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/socket.io': { target: SERVER, ws: true },
      '/api': { target: SERVER },
      '/media': { target: SERVER },
    },
  },
});
