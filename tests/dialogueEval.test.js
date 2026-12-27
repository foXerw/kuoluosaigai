// @vitest-environment node
import { it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

it('checks local dialogue samples, rejecting failures without echoing private text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dialogue-eval-'))
  try {
    const file = join(dir, 'replies.jsonl')
    function evaluate(reply) {
      writeFileSync(file, [
        { expected: 'silent', reply: '' },
        { expected: 'reply', reply, previous: 'PRIVATE', required: ['云顶'], forbidden: ['PRIVATE'] },
      ].map(row => JSON.stringify(row)).join('\n'))
      const result = spawnSync(process.execPath, ['scripts/eval-dialogue.mjs', file], { encoding: 'utf8' })
      expect(result.stdout + result.stderr).not.toContain('PRIVATE')
      return result
    }
    expect(evaluate('云顶见').status).toBe(0)
    const failed = evaluate('PRIVATE！')
    expect(failed.status).toBe(1)
    expect(failed.stdout).toContain('样本 · 避免重复 0/1 失败序号 2')
    expect(failed.stdout).toContain('样本 · 避免越界 0/1 失败序号 2')
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})

it('checks negation, target and information lost before delivery', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dialogue-visible-'))
  try {
    const file = join(dir, 'replies.jsonl')
    writeFileSync(file, [
      { expected: 'reply', reply: '并不是九点去西湖。', required: ['九点', '西湖'] },
      { expected: 'reply', reply: '我在。九点去西湖。', delivered: ['我在。'], target: 'A', expectedTarget: 'B' },
    ].map(row => JSON.stringify(row)).join('\n'))
    const result = spawnSync(process.execPath, ['scripts/eval-dialogue.mjs', file], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    for (const name of ['关键信息', '回复对象', '送达完整']) expect(result.stdout).toContain(name + ' 0/1')
    expect(result.stdout).not.toContain('西湖')
  } finally { rmSync(dir, { force: true, recursive: true }) }
})

it('blinds paired answers and scores without printing the samples',async()=>{
  const {readFileSync}=await import('node:fs')
  const dir=mkdtempSync(join(tmpdir(),'blind-test-'))
  const out=join(dir,'comparison')
  const run=(...args)=>spawnSync(process.execPath,['scripts/blind-dialogue.mjs',...args],{encoding:'utf8'})
  try {
    for(const code of ['old','new']) writeFileSync(join(dir,code),JSON.stringify({question:'private text',reply:code,metadata:'private field'}))
    const initial=run('prepare',out,join(dir,'old'),join(dir,'new'))
    expect(initial.status).toBe(0)
    expect(initial.stdout).not.toContain('private')
    const path=join(out,'review.jsonl')
    const row=JSON.parse(readFileSync(path,'utf8'))
    expect(row.metadata).toBeUndefined()
    const vote=row.A==='new'?'A':'B'
    writeFileSync(path,JSON.stringify({...row,natural:vote,role:'tie',tone:'tie',correct:vote}))
    const score=run('score',out)
    expect(score.status).toBe(0)
    expect(score.stdout).toContain('correct {"left":0,"right":1,"tie":0}')
    expect(score.stdout).not.toContain('private')
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
