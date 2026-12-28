import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, open: false },
  // (The same address as the dev server, so what the browser keeps for the app is the same in both.)
  preview: { port: 5173, strictPort: true },
});
