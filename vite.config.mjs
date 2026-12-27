import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

// Expose only the legacy public endpoint. Keep the eight-digit content hashes
// shared with scripts/precompress.mjs and server/static.js.
export default defineConfig(({ mode }) => ({
  plugins: [vue()],
  server: { port: 8080 },
  define: {
    'import.meta.env.VUE_APP_WS_URL': JSON.stringify(loadEnv(mode, '.', 'VUE_APP_WS_URL').VUE_APP_WS_URL || ''),
  },
  build: {
    rolldownOptions: {
      output: {
        hashCharacters: 'hex',
        entryFileNames: 'js/[name].[hash:8].js',
        chunkFileNames: 'js/[name].[hash:8].js',
        assetFileNames: '[ext]/[name].[hash:8][extname]',
      },
    },
  },
}))
