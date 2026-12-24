import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const COMPRESSIBLE_EXT_RE = /\.(js|mjs|css|html|svg|json)$/i
const MIN_COMPRESS_BYTES = 1024

/**
 * Zero-dependency build-time asset precompression (`.br` quality 9 + `.gz` level 9)
 * served directly by `@fastify/static` (`preCompressed: true`) and nginx without
 * per-request compression CPU.
 */
function precompressAssets(): Plugin {
  let outDir = 'dist'
  let shouldWrite = true
  return {
    name: 'net3d-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
      shouldWrite = config.build.write !== false
    },
    closeBundle() {
      if (!shouldWrite || !fs.existsSync(outDir)) return
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) {
            walk(full)
          } else if (entry.isFile() && COMPRESSIBLE_EXT_RE.test(entry.name)) {
            const raw = fs.readFileSync(full)
            if (raw.length < MIN_COMPRESS_BYTES) continue
            const br = zlib.brotliCompressSync(raw, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
                [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
              },
            })
            const gz = zlib.gzipSync(raw, { level: 9 })
            fs.writeFileSync(`${full}.br`, br)
            fs.writeFileSync(`${full}.gz`, gz)
          }
        }
      }
      walk(outDir)
    },
  }
}

export default defineConfig({
  plugins: [react(), precompressAssets()],
  // Read VITE_* vars from the repo-root .env (single env file for the whole
  // monorepo); only VITE_-prefixed vars are exposed to the client bundle.
  envDir: '../..',
  server: {
    port: 5173,
    proxy: {
      // Infrahub server (dual-backend dev) — must precede '/api' since
      // '/api-infrahub/...' also starts with '/api'; first match wins. The
      // prefix is stripped so the upstream sees ordinary '/api/...' routes.
      '/api-infrahub': {
        target: 'http://localhost:3002',
        // Preserve browser Host so server-side CSRF Origin checks match http://localhost:5173.
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api-infrahub/, '/api'),
      },
      '/api': {
        target: 'http://localhost:3001',
        // Object form avoids Vite's string-shorthand default of changeOrigin: true.
        changeOrigin: false,
      },
    },
  },
})
