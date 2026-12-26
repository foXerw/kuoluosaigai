// 压缩只发生在构建机。静态托管可忽略这些旁路文件，统一服务按请求协商。
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

for (const dir of ['js', 'css']) {
  const root = new URL(`../dist/${dir}/`, import.meta.url)
  const entries = await readdir(root).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of entries) {
    if (!/\.[a-f0-9]{8}\.(js|css)$/i.test(name)) continue
    const content = await readFile(new URL(name, root))
    await writeFile(new URL(name + '.gz', root), gzipSync(content, { level: 9 }))
  }
}
