import {decodeNovel} from './decodeNovel'
import {inspectText} from './textTools'

export async function previewNovel(file:File) {
  if(!/\.(txt|docx)$/i.test(file.name)) throw new Error('请选择 DOCX 或 TXT 文件。')
  if(file.size>32*1024*1024) throw new Error('请选择小于 32 MB 的文件。')
  const bytes=new Uint8Array(await file.arrayBuffer())
  const fallback=file.name.replace(/\.(txt|docx)$/i,'')
  let title=fallback, body=''
  if(/\.docx$/i.test(file.name)){
    const {unzipSync,strFromU8}=await import('fflate')
    const name='word/document.xml'
    const entry=unzipSync(bytes,{filter:item=>item.name===name && item.originalSize<=32*1024*1024})[name]
    if(!entry) throw new Error('无法读取 Word 正文，请确认文件为有效的 DOCX 且正文小于 32 MB。')
    const doc=new DOMParser().parseFromString(strFromU8(entry),'application/xml')
    if(doc.querySelector('parsererror'))throw new Error('Word 正文格式有误。')
    const root=doc.getElementsByTagNameNS('*','body')[0]
    if(!root) throw new Error('缺少 Word 正文。')
    const lines=Array.from(root.getElementsByTagNameNS(root.namespaceURI,'p'),p=>
      Array.from(p.getElementsByTagNameNS(root.namespaceURI,'*'),el=>
        el.localName==='t'?el.textContent:el.localName==='tab'?'\t':el.localName==='br'?'\n':'').join(''))
    const first=lines.findIndex(line=>line.trim())
    const candidate=lines[first]?.trim()??''
    if(candidate && candidate.length<100 && !inspectText(candidate).byChapter &&
      (lines[first+1]?.trim()==='前情提要'||fallback.replace(/[\s_·]/g,'').includes(candidate.replace(/[\s_·]/g,''))) && lines.slice(first+1).some(s=>s.trim())){
      title=candidate.replace(/\s*·\s*/g,'·')
      lines.splice(first,1)
    }
    body=lines.join('\n').trim()
  }else body=decodeNovel(bytes)
  if(!body.trim())throw new Error('没有可导入的文字。')
  return {title,body,...inspectText(body)}
}
