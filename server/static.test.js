import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

// KUO_DIST_DIR 在 index.js 模块加载时读取，故在 beforeAll 里先设环境再动态 import；
// 动态 import 会被缓存，所以整组用例共享同一个 dist 目录与 server。
describe('static serving', () => {
  let dir, server, port

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuo-dist-'))
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><title>KUO</title><!-- MARK-XYZ --><script type="module" src="/app.aabbccdd.js"></script><link rel="stylesheet" href="/app.12345678.css">',
    )
    fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg></svg>')
    fs.writeFileSync(path.join(dir, 'app.aabbccdd.js'), 'const app = true')
    fs.writeFileSync(path.join(dir, 'app.aabbccdd.js.gz'), gzipSync('const app = true'))
    fs.writeFileSync(path.join(dir, 'app.12345678.css'), 'body {}')
    process.env.KUO_DIST_DIR = dir
    const { createServer } = await import('./index.js')
    server = createServer()
    port = await server.start(0)
  })

  afterAll(async () => {
    if (server) await server.close()
    delete process.env.KUO_DIST_DIR
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  function get(reqPath, headers = {}, method = 'GET') {
    return new Promise((resolve, reject) => {
      const req = http.get({ port, path: reqPath, headers, method }, (res) => {
        const chunks = []
        res.on('data', (d) => chunks.push(d))
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            type: res.headers['content-type'],
            cache: res.headers['cache-control'],
            headers: res.headers,
            raw: Buffer.concat(chunks),
            body: Buffer.concat(chunks).toString(),
          }),
        )
      })
      req.on('error', reject)
    })
  }

  it('readiness cannot be confused with the SPA fallback or a missing front end', async () => {
    expect(await get('/readyz')).toMatchObject({ status: 204, body: '', cache: 'no-store' })
    expect((await get('/typo')).status).toBe(200)
    const index = path.join(dir, 'index.html')
    fs.renameSync(index, index + '.offline')
    try {
      expect((await get('/readyz')).status).toBe(503)
    } finally {
      fs.renameSync(index + '.offline', index)
    }
  })

  it('fails readiness on missing entry assets, even if a compressed copy exists', async () => {
    for (const name of ['app.aabbccdd.js', 'app.12345678.css']) {
      const file = path.join(dir, name)
      fs.renameSync(file, file + '.offline')
      try {
        expect((await get('/readyz')).status).toBe(503)
      } finally {
        fs.renameSync(file + '.offline', file)
      }
      expect((await get('/readyz')).status).toBe(204)
    }
  })

  it('checks lazy chunks and compressed sizes from the build inventory', async () => {
    const file = path.join(dir, 'build-assets.json')
    try {
      const sizes = { 'app.aabbccdd.js.gz': fs.statSync(path.join(dir, 'app.aabbccdd.js.gz')).size }
      fs.writeFileSync(file, JSON.stringify(sizes))
      expect((await get('/readyz')).status).toBe(204)
      fs.writeFileSync(file, JSON.stringify({ ...sizes, 'lazy.11223344.js': 100 }))
      expect((await get('/readyz')).status).toBe(503)
      sizes['app.aabbccdd.js.gz'] += 1
      fs.writeFileSync(file, JSON.stringify(sizes))
      expect((await get('/readyz')).status).toBe(503)
      fs.writeFileSync(file, '{')
      expect((await get('/readyz')).status).toBe(503)
    } finally {
      fs.unlinkSync(file)
    }
  })

  it('checks the bytes of raw, compressed and lazy assets even after a successful probe', async () => {
    const file = path.join(dir, 'build-assets.json')
    const index = path.join(dir, 'index.html')
    const original = fs.readFileSync(index)
    const extra = ['app.12345678.css.gz', 'lazy.abcdef12.js', 'lazy.abcdef12.js.gz']
    try {
      fs.appendFileSync(index, '<meta name="kuo-build" content="2">')
      expect((await get('/readyz')).status).toBe(503)
      for (const name of extra) fs.writeFileSync(path.join(dir, name), name)
      const files = {}
      for (const name of ['index.html', 'app.aabbccdd.js', 'app.aabbccdd.js.gz', 'app.12345678.css', ...extra]) {
        const data = fs.readFileSync(path.join(dir, name))
        files[name] = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
      }
      fs.writeFileSync(file, JSON.stringify({ version: 2, files }))
      expect((await get('/readyz')).status).toBe(204)
      for (const name of Object.keys(files)) {
        const target = path.join(dir, name)
        const data = fs.readFileSync(target)
        const changed = Buffer.from(data)
        changed[0] ^= 1
        fs.writeFileSync(target, changed)
        expect((await get('/readyz')).status, name).toBe(503)
        fs.writeFileSync(target, data)
        expect((await get('/readyz')).status, name).toBe(204)
      }
      delete files['app.aabbccdd.js']
      fs.writeFileSync(file, JSON.stringify({ version: 2, files }))
      expect((await get('/readyz')).status).toBe(503)
    } finally {
      fs.writeFileSync(index, original)
      for (const name of [...extra, 'build-assets.json']) fs.rmSync(path.join(dir, name), { force: true })
    }
  })

  it('serves index.html at /', async () => {
    const r = await get('/')
    expect(r.status).toBe(200)
    expect(r.type).toContain('text/html')
    expect(r.cache).toBe('no-cache') // 发版后不得缓存旧壳
    expect(r.body).toContain('MARK-XYZ')
  })

  it('SPA 回退同样 no-cache（未知路径拿到的还是 index.html）', async () => {
    const r = await get('/rooms/abcdef')
    expect(r.type).toContain('text/html')
    expect(r.cache).toBe('no-cache')
    expect(r.body).toContain('MARK-XYZ')
  })

  it('falls back to index.html for unknown paths (SPA)', async () => {
    const r = await get('/no-such-route')
    expect(r.status).toBe(200)
    expect(r.type).toContain('text/html')
    expect(r.body).toContain('MARK-XYZ')
  })

  it('serves a real asset with the right mime type', async () => {
    const r = await get('/logo.svg')
    expect(r.status).toBe(200)
    expect(r.type).toContain('image/svg+xml')
    expect(r.body).toContain('<svg>')
  })

  it('serves precompressed hashed assets and respects gzip opt-out', async () => {
    const gzip = await get('/app.aabbccdd.js?v=1', { 'accept-encoding': 'br, gzip;q=0.8' })
    expect(gzip.status).toBe(200)
    expect(gzip.headers['content-encoding']).toBe('gzip')
    expect(gzip.headers.vary).toBe('Accept-Encoding')
    expect(gzip.type).toContain('javascript')
    expect(gzip.cache).toContain('immutable')
    expect(gunzipSync(gzip.raw).toString()).toBe('const app = true')
    const raw = await get('/app.aabbccdd.js', { 'accept-encoding': 'gzip;q=0, br' })
    expect(raw.headers['content-encoding']).toBeUndefined()
    expect(raw.body).toBe('const app = true')
    expect(raw.headers.etag).not.toBe(gzip.headers.etag)
    const css = await get('/app.12345678.css', { 'accept-encoding': 'gzip' })
    expect(css.cache).toContain('immutable')
    expect(css.headers['content-encoding']).toBeUndefined()
    expect(css.body).toBe('body {}')
  })

  it('never marks a fallback shell immutable, even for a missing hashed script', async () => {
    const r = await get('/app.aaaaaaaa.js', { 'accept-encoding': 'gzip' })
    expect(r.type).toContain('text/html')
    expect(r.cache).toBe('no-cache')
    expect(r.headers['content-encoding']).toBeUndefined()
    expect(r.body).toContain('MARK-XYZ')
  })

  it('revalidates the shell and returns metadata alone for HEAD', async () => {
    const first = await get('/')
    const cached = await get('/rooms/testing', { 'if-none-match': first.headers.etag })
    expect(cached.status).toBe(304)
    expect(cached.body).toBe('')
    const head = await get('/index.html', {}, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.headers['content-length']).toBe(String(first.raw.length))
    expect(head.body).toBe('')
    expect((await get('/logo.svg')).cache).toBe('no-cache')
  })

  it('handles malformed URL encoding without interrupting subsequent requests', async () => {
    expect((await get('/%')).status).toBe(400)
    expect((await get('/')).status).toBe(200)
  })
})
