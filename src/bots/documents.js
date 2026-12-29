// Text extraction only. Do not render PDF actions, embedded links or scripts.
export async function readDocument(file, limit = 12000) {
  if (!file?.size || file.size > 3 * 1024 * 1024) throw Error('请选择非空且不超过 3 MiB 的文件')
  let text = ''
  if (/\.(txt|md|markdown)$/i.test(file.name)) {
    text = await file.text()
  } else if (/\.(csv|tsv)$/i.test(file.name)) {
    text = tableRows(await file.text(),/\.tsv$/i.test(file.name) ? '\t' : ',',limit)
  } else if (/\.pdf$/i.test(file.name)) {
    const [pdf, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    pdf.GlobalWorkerOptions.workerSrc = worker.default
    const task = pdf.getDocument({data:await file.arrayBuffer(), isEvalSupported:false, useWorkerFetch:false, disableFontFace:true})
    try {
      const doc = await task.promise
      if (doc.numPages > 60) throw Error('请先提取需要的页面，最多 60 页')
      for (let i=1; i<=doc.numPages; i++) {
        const page = await doc.getPage(i)
        const content = await page.getTextContent()
        const body=content.items.map(item=>(item.str || '')+(item.hasEOL?'\n':' ')).join('')
        if(body.trim()) text += '【第 '+i+' 页】'+body+'\n'
        page.cleanup()
        if (text.length > limit) break
      }
    } finally { await task.destroy() }
  } else throw Error('请选择文本、Markdown、CSV、TSV 或 PDF')
  if (!text.trim()) throw Error('文件没有可提取的文字，扫描件请作为图片上传')
  if (text.length > limit) throw Error('资料超过可用字数，请先节选后再导入')
  return text.trim().replace(/\r\n?/g,'\n').split('\n').flatMap(s=>s.match(/.{1,360}/gu)||[]).join('\n')
}

// Treat formulas as inert text. Preserve quoted separators and embedded newlines.
function tableRows(raw,separator,limit) {
  let quoted=false,cell='',row=[],out='',count=0
  const text=raw.replace(/\r\n?/g,'\n')
  if(text.length>limit*2) throw Error('表格过长，请先节选')
  for(let i=0;i<=text.length;i++) {
    const ch=text[i]??'\n'
    if(ch==='"' && (quoted || !cell)) {
      if(quoted && text[i+1]==='"') { cell+='"'; i++ }
      else quoted=!quoted
    } else if(!quoted && (ch===separator || ch==='\n')) {
      row.push(cell)
      cell=''
      if(ch==='\n') {
        if(row.some(Boolean)) out+='【行 '+(++count)+'】'+row.join(' | ')+'\n'
        row=[]
      }
    } else cell+=ch==='\n'?' ':ch
  }
  if(quoted) throw Error('表格引号未闭合')
  return out
}
