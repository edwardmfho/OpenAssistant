import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('./src/renderer/', import.meta.url)),
  base: './',
  resolve: { alias: { '@': fileURLToPath(new URL('./src/renderer/', import.meta.url)) } },
  plugins: [
    {
      name: 'renderer-csp',
      transformIndexHtml(html, context) {
        const dev = Boolean(context.server)
        const policy = [
          "default-src 'none'",
          dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
          dev ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
          dev ? "connect-src 'self' ws://127.0.0.1:*" : "connect-src 'none'",
          "font-src 'self'",
          "img-src 'self' blob:",
          "base-uri 'none'",
          "form-action 'none'",
        ].join('; ')
        return html.replace('RENDERER_CSP', policy)
      },
    },
    react(),
    tailwindcss(),
  ],
  build: {
    outDir: fileURLToPath(new URL('./dist/renderer/', import.meta.url)),
    emptyOutDir: true,
  },
})
