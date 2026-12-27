import { open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

// 统一生产服务：同进程托管 dist/ 静态前端；可用 KUO_DIST_DIR 覆盖（测试用）
const DIST_DIR = process.env.KUO_DIST_DIR
  ? path.resolve(process.env.KUO_DIST_DIR)
  : fileURLToPath(new URL('../dist', import.meta.url))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

// 只长期缓存 Vite 输出的带内容哈希的脚本和样式。HTML、图标与 SPA 回退始终重新验证。
const HASHED = /\.[a-f0-9]{8}\.(js|css)$/i

function acceptsGzip(value = '') {
  return value.split(',').some(item => {
    const match = /^\s*gzip\s*(?:;\s*q\s*=\s*([01](?:\.\d+)?))?\s*$/i.exec(item)
    return match && (match[1] == null || Number(match[1]) > 0)
  })
}

function isInside(root, file) {
  const relative = path.relative(root, file)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

async function openAsset(root, relative) {
  const file = path.resolve(root, relative)
  if (!isInside(root, file)) return null
  try {
    const resolved = await realpath(file)
    if (!isInside(root, resolved)) return null
    const handle = await open(resolved, 'r')
    try {
      const stat = await handle.stat()
      if (stat.isFile()) return { handle, stat }
    } catch (error) {
      await handle.close()
      throw error
    }
    await handle.close()
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw error
  }
  return null
}

function fail(res, status, message) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(message)
}

// Read only our bounded Vite entry and build inventory. Do not follow the
// SPA fallback when checking assets or depend on a browser's gzip support.
async function readMetadata(root, name) {
  const asset = await openAsset(root, name)
  if (!asset) return null
  try {
    if (!asset.stat.size || asset.stat.size > 256 * 1024) throw new Error('Invalid build metadata')
    return await asset.handle.readFile('utf8')
  } finally {
    await asset.handle.close()
  }
}

async function checkAssets() {
  const root = await realpath(DIST_DIR)
  const html = await readMetadata(root, 'index.html')
  if (!html) return false
  // Also support deployments built before the inventory was introduced.
  const inventory = await readMetadata(root, 'build-assets.json')
  const sizes = inventory === null ? {} : JSON.parse(inventory)
  if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes)) return false
  const files = new Map(Object.entries(sizes))
  if (files.size > 512 || [...files.values()].some(size => !Number.isSafeInteger(size) || size <= 0)) return false
  let hasEntry = false
  for (const match of html.matchAll(/<(script|link)\b[^>]*?\b(?:src|href)=["']([^"'?#]+)[^"']*["'][^>]*>/gi)) {
    const name = match[2].replace(/^\//, '')
    if (!/\.(?:js|mjs|css)$/i.test(name)) continue
    if (match[1].toLowerCase() === 'script' && /\.m?js$/i.test(name)) hasEntry = true
    if (!files.has(name)) files.set(name, null)
  }
  if (!hasEntry) return false
  for (const [name, size] of files) {
    const asset = await openAsset(root, name)
    if (!asset) return false
    await asset.handle.close()
    if (!asset.stat.size || (size !== null && asset.stat.size !== size)) return false
  }
  return true
}

// Concurrent probes may share one scan. Never retain a positive result
// across checks: a failed deployment can replace assets in the same path.
let scanning
export function assetsReady() {
  scanning ??= checkAssets().catch(() => false).finally(() => { scanning = null })
  return scanning
}

export async function serveStatic(req, res) {
  let relative
  try {
    relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '')
    if (relative.includes('\0')) throw new TypeError('Invalid path')
  } catch {
    return fail(res, 400, 'bad path')
  }

  let asset
  try {
    const root = await realpath(DIST_DIR)
    const hashed = HASHED.test(relative)
    let gzip = false
    if (hashed && acceptsGzip(req.headers['accept-encoding'])) {
      asset = await openAsset(root, relative + '.gz')
      gzip = !!asset
    }
    if (!asset && relative) asset = await openAsset(root, relative)
    if (!asset) {
      relative = 'index.html'
      asset = await openAsset(root, relative)
    }
    if (!asset) return fail(res, 404, 'not found')

    const { stat, handle } = asset
    const ext = path.extname(relative).toLowerCase()
    const cache = HASHED.test(relative)
    const etag = `W/"${stat.size}-${stat.mtimeMs}-${gzip ? 'gz' : 'raw'}"`
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': cache ? 'public, max-age=31536000, immutable' : 'no-cache',
      etag,
    }
    if (cache) headers.vary = 'Accept-Encoding'
    if (gzip) headers['content-encoding'] = 'gzip'
    const tags = req.headers['if-none-match']?.split(',').map(t => t.trim())
    if (tags?.includes(etag) || tags?.includes('*')) {
      res.writeHead(304, headers)
      return res.end()
    }
    res.writeHead(200, { ...headers, 'content-length': stat.size })
    if (req.method === 'HEAD') return res.end()
    await pipeline(handle.createReadStream(), res)
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy()
    if (error.code === 'ENOENT') return fail(res, 502, 'Front-end not built. Run `npm run build` first.')
    fail(res, 500, 'unable to serve file')
  } finally {
    await asset?.handle.close().catch(() => {})
  }
}
