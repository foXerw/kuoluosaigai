// 压缩只发生在构建机。静态托管可忽略这些旁路文件，统一服务按请求协商。
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

const dist = new URL('../dist/', import.meta.url)
const sizes = { 'index.html': (await readFile(new URL('index.html', dist))).length }
for (const dir of ['js', 'css']) {
  const root = new URL(`../dist/${dir}/`, import.meta.url)
  const entries = await readdir(root).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of entries) {
    if (!/\.[a-f0-9]{8}\.(js|css)$/i.test(name)) continue
    const content = await readFile(new URL(name, root))
    const gz = gzipSync(content, { level: 9 })
    await writeFile(new URL(name + '.gz', root), gz)
    sizes[dir + '/' + name] = content.length
    sizes[dir + '/' + name + '.gz'] = gz.length
  }
}

// Include dynamically imported chunks that do not appear in index.html.
await writeFile(new URL('build-assets.json', dist), JSON.stringify(sizes))
