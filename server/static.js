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

export async function assetsReady() {
  try {
    const asset = await openAsset(await realpath(DIST_DIR), 'index.html')
    if (!asset) return false
    await asset.handle.close()
    return asset.stat.size > 0
  } catch {
    return false
  }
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
