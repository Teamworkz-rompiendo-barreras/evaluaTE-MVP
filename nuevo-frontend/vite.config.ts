import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// Las dos tipografías que se ven nada más abrir (texto y titulares) se
// precargan. Vite les pone un hash en el nombre, así que el enlace se
// escribe al compilar, cuando ya se conoce el nombre definitivo.
const CRITICAL_FONTS = [
  /atkinson-hyperlegible-latin-400-normal-[\w-]+\.woff2$/,
  /epilogue-latin-700-normal-[\w-]+\.woff2$/,
]

function preloadCriticalFonts(): Plugin {
  return {
    name: 'preload-critical-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {})
        return CRITICAL_FONTS.flatMap((pattern) => {
          const file = files.find((name) => pattern.test(name))
          if (!file) return []
          return [{
            tag: 'link',
            attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${file}`, crossorigin: '' },
            injectTo: 'head' as const,
          }]
        })
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), preloadCriticalFonts()],
  server: {
    port: 3005,
    proxy: {
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
    },
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react'
          if (/node_modules\/(react-router|react-router-dom)\//.test(id)) return 'router'
          if (/node_modules\/(@reduxjs\/toolkit|react-redux|redux-persist|redux|redux-thunk|immer|reselect|use-sync-external-store)\//.test(id)) return 'redux'
          if (/node_modules\/react-hook-form\//.test(id)) return 'forms'
          if (/node_modules\/(@sentry|@sentry-internal)\//.test(id)) return 'sentry'
          return undefined
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
