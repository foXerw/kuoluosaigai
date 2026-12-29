// Local two-arm comparisons only. Inputs must already be authorized and redacted.
// Keep the assignment key separate from the copy reviewed by human raters.
import { randomInt } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const [action, dir, left, right] = process.argv.slice(2)
function read(file) {
  try {
    const lines = readFileSync(file,'utf8').trim().split(/\r?\n/)
    return lines.map(s=>JSON.parse(s))
  } catch { throw Error('无法读取 JSONL 样本，请检查内容格式') }
}
const write=(name,rows)=>writeFileSync(join(dir,name),rows.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx',mode:0o600})
const fields = ['natural','role','tone','correct']
if (action==='prepare' && dir && left && right) {
  const a=read(left), b=read(right)
  if (!a.length || a.length!==b.length) throw Error('两组长度必须相同')
  const map=[]
  const rows=a.map((record,i)=>{
    const pair=[record,b[i]]
    if (!record.question || typeof record.question!=='string' || record.question!==b[i].question ||
      ['model','dryRun','temperature','maxTokens','limit','priceIn','priceOut'].some(k=>record[k]!==b[i][k]) ||
      pair.some(r=>typeof r.reply!=='string'||[r.delivered,r.planned].some(parts=>parts!==undefined &&
       (!Array.isArray(parts)||parts.some(s=>typeof s!=='string'))))) throw Error('请核对第 '+(i+1)+' 对样本')
    const swap=randomInt(2)===1
    map.push({id:i+1,swap})
    const [A,B]=(swap?pair.reverse():pair).map(r=>r.delivered?.join('')??r.planned?.join('')??r.reply)
    return {id:i+1,question:record.question,A,B,natural:null,role:null,tone:null,correct:null}
  })
  mkdirSync(dir,{mode:0o700})
  write('key.jsonl',map)
  write('review.jsonl',rows)
  console.log('已生成',rows.length,'对样本，请在 review.jsonl 按项填写 A、B 或 tie，单独保留 key.jsonl')
} else if(action==='score' && dir) {
  const key=read(join(dir,'key.jsonl'))
  const votes=read(join(dir,'review.jsonl'))
  if (key.length!==votes.length || votes.some((r,i)=>r.id!==i+1 || key[i].id!==r.id ||
    typeof key[i].swap!=='boolean' || fields.some(f=>!['A','B','tie'].includes(r[f])))) throw Error('请保持样本编号和顺序，逐项填入 A、B 或 tie')
  for (const field of fields) {
    const totals={left:0,right:0,tie:0}
    votes.forEach((r,i)=>totals[r[field]==='tie'?'tie':(r[field]==='B')===key[i].swap?'left':'right']++)
    console.log(field,JSON.stringify(totals))
  }
} else throw Error('用法为 prepare 新目录 左.jsonl 右.jsonl 或 score 已评目录')
