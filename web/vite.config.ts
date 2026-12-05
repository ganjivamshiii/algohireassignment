import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const services = { registration: 3001, allocation: 3002, scoring: 3003, results: 3004, notifications: 3005 };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') } },
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      Object.entries(services).map(([name, port]) => [
        `/api/${name}`,
        { target: `http://localhost:${port}`, rewrite: (p: string) => p.replace(`/api/${name}`, '') },
      ]),
    ),
  },
});
