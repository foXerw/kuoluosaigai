import { requestId } from './requestId.js'
import { evidenceCheck } from './recall.js'
import { MAX_TEXT, clampText } from './prompt.js'
import { planReply, isSilence, HUMANIZE_DEFAULTS } from './humanize.js'
import { RHYTHM_DEFAULTS } from './rhythm.js'
import { pause } from './delivery.js'

export function between(rng, [lo, hi]) {
  return Math.min(hi, lo + Math.floor(rng() * (hi - lo + 1)))
}

// Only the runner owns room lifetime and accounting. The outbox owns
// the complete plan, reservations, transport and receipt barrier.
export async function dispatchReply({
  job, res, references, matches, sequence, humanize, humanizeRng, targetLen,
  drowsy, intent, rhythm, thinkMs, sleep, minute, gate, connection, badge, batch,
  responding, signal, now, onDiagnostic, current, canRun, delivery, wrote,
}) {
  const reject = code => {
    job.result = code
    onDiagnostic?.({deliveryError:code})
  }
  if (!current()) return
  let activeLease, turn, count=0
  const release=()=>activeLease?.release()
  signal.addEventListener('abort',release,{once:true})
  try {
    let segments
    const evidence=evidenceCheck(res.text,references,job)
    if(job.tool?.kind==='weather' && !isSilence(res.text)) res.text+='\n天气来源 https://open-meteo.com/'
    if (job.source && !isSilence(res.text)) res.text += '\n参考 ' + job.source.url
    if (humanize) {
      // 沉默 → 整轮不发送、不记账、不掷 typing/afk（预算按“实际发出的消息”计）。
      // drowsy 时不拆段：迷糊的人不会连珠炮。
      const plan = planReply(res.text, { rng: humanizeRng, targetLen, allowSegments: !drowsy })
      if (plan.tooLong) reject('too-long')
      if (plan.silent) return
      segments = plan.segments
    } else {
      const text = clampText(res.text) // B6：发送前必截（llm 只 trim 不截断）
      segments = text ? [text] : []
    }
    if (!segments.length) return

    if (segments.length > (gate?.remaining?.() ?? Infinity)) {
      if (Array.from(res.text).length > MAX_TEXT) { reject('limit'); return }
      segments = [res.text]
    }
    turn = { id: sequence, frame: job.frame, delivered: [], ids:[], votes:new Map(),
      began: job.began, totals:job.totals, references, matches, evidence, manual: job.manual ? { question: job.question, source: job.source,
        requiresFile: !!(job.media || job.documentText || job.tool), follow: job.follow } : null }
    const typing = humanize && intent.fast && !drowsy ? 0 : rhythm.typingDelay(segments.join('').length)
    // 合计封顶 Math.min(think+typing, 15000)：第二段只补差值（drowsy 用加长后的 thinkMs）
    await sleep(Math.max(0, Math.min(typing, RHYTHM_DEFAULTS.totalDelayCapMs - thinkMs)))
    if (!current()) return
    const waitMs=minute.delay(segments.length)
    if (waitMs>0) {
      onDiagnostic?.({waitingUntil:now()+waitMs})
      if(responding) connection.send({...responding,active:true,phase:'waiting'})
      await pause(waitMs,signal)
      onDiagnostic?.({waitingUntil:null})
      if(!current()) return
      if(minute.delay(segments.length)>0) { reject('limit'); return }
    }
    if (gate?.reserve) {
      if (segments.length > gate.remaining() && Array.from(res.text).length <= MAX_TEXT) segments = [res.text]
      activeLease = gate.reserve(segments.length, job.direct)
      if (!activeLease) { reject('limit'); return }
    }
    const grouped=batch && segments.length>1
    turn.expected=segments.length
    const ack=batch ? Promise.withResolvers() : null
    turn.resolve=ack?.resolve
    const parts=segments.map(text=>({text,requestId:requestId()}))
    const envelope={roomId:connection.currentRoomId,badge,...(job.direct && job.frame?.id ? {replyTo:job.frame.id} : {})}
    const eligible=()=>current() && canRun() &&
      (activeLease ? activeLease.take() : !gate?.canDeliver || gate.canDeliver(job.direct))
    if(grouped && (!parts.every(eligible) || !connection.send({...envelope,type:'message-batch',parts}))) return
    for (let i = 0; i < segments.length; i++) {
      if (!grouped && i > 0) {
        // 段间拟人停顿（spec §10.2“间隔抽延迟”）：固定 8s minGap 管不到同一轮的连发，
        // 由 350–1200ms 的短停顿制造“想到一句发一句”的节奏。
        await sleep(between(humanizeRng, HUMANIZE_DEFAULTS.segmentGapMs))
        // 每段前复查：停机/切房/换房/被 rate 冷却——剩余段一律不发，绝不把旧房的话
        // 带进新房，也不在限速冷却中硬发。
        if (turn.finished || !current()) return
      }
      const {text,requestId:receipt}=parts[i]
      const roomId=envelope.roomId
      if(!grouped && (!eligible() || !connection.send({type:'message',...envelope,requestId:receipt,text}))) return

      delivery.track(receipt,wrote({roomId,text,index:i}),turn,i)
      count++
      minute.wrote()
    }
    if(ack) await ack.promise
  } finally {
    if(count && count<turn.expected) delivery.finish(turn,'unconfirmed')
    signal.removeEventListener('abort',release)
    release()
  }
}
