import {useEffect, useState} from 'react'
import {Download, Link2, LocateFixed, Sparkles} from 'lucide-react'

type Evidence={action:string;quote:string;paragraph:number;start:number;end:number}
type Chain={id:string;question:string;weight:number;reason:string;premise:Evidence;trigger:Evidence;result:Evidence}
type Reference={status:'idle'|'running'|'failed'|'ready';error?:string;model?:string;frozen_at?:string;
  chains?:Chain[];rejected?:{id:string;question:string;reason:string}[];candidate_count?:number}
type Props={story:number;revision:number;visible:boolean;locate:(start:number,end:number,quote:string)=>void}

export default function CausalReference({story,revision,visible,locate}:Props){
  const url='/api/causal-reference/'+story+'/'+revision
  const [data,setData]=useState<Reference>()
  const [error,setError]=useState('')
  const [missing,setMissing]=useState(false)
  const [sending,setSending]=useState(false)
  const [refresh,setRefresh]=useState(0)
  const running=data?.status==='running'
  useEffect(()=>{
    if(!visible||sending)return
    const controller=new AbortController()
    let timer:number
    async function read(){
      try{
        const r=await fetch(url,{signal:controller.signal})
        if(controller.signal.aborted)return
        setMissing(r.status===404)
        if(r.status===404){setData(undefined);return}
        const next=await r.json()
        if(!r.ok)throw Error(next.detail||'标注状态读取失败')
        if(controller.signal.aborted)return
        setData(next)
        if(next.status==='running')timer=window.setTimeout(read,2500)
      }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'请刷新标注状态')}
    }
    void read()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[url,visible,sending,refresh])

  async function start(){
    if(!confirm('将全文发送给当前文本模型提取因果链，再将全文与候选发给同一模型复核。最多调用两次，会产生模型用量。成功后本版结果自动固定，是否继续？'))return
    setSending(true);setError('')
    try{
      const r=await fetch(url,{method:'POST'})
      if(r.status===404){setData(undefined);setMissing(true);return}
      const result=await r.json()
      if(!r.ok)throw Error(result.detail||'标注启动失败')
      setData(result)
    }catch(e){setError(e instanceof Error?e.message:'请求失败，请刷新标注状态')}
    finally{setSending(false)}
  }
  function download(){
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
    a.download='AI参考因果链-'+story+'-v'+revision+'.json'
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),3000)
  }
  return <section className="analysis-card" aria-label="AI 参考因果链">
    <h3><Link2/>AI 参考因果链</h3>
    {missing?<div role="alert">
      <p className="analysis-error">当前服务缺少 AI 标注接口。请使用新版工作台，单独刷新旧页面无法更新后台。</p>
      <div className="analysis-actions">
        {location.hostname==='127.0.0.1'&&location.port==='8770'&&
          <a href={'http://127.0.0.1:8765/?analysis='+story} target="_blank" rel="noopener noreferrer">在新版工作台打开本书的小说分析</a>}
        <small>如果新版服务尚未启动，请双击项目中的 start.cmd，再访问 8765 端口。</small>
        <button onClick={()=>setRefresh(n=>n+1)}>重新检查接口</button>
      </div>
    </div>:data?.status==='ready'?<>
      <p>原文 v{revision} 已固定 · {data.model} · 候选 {data.candidate_count} 条，保留 {data.chains?.length} 条</p>
      <div className="analysis-actions"><small>仅供自动评价参考，未经人工复核。分场和分镜生成不会读取此表。</small>
        <button className="right" onClick={download}><Download/>导出参考集</button></div>
      {data.chains?.map(c=><details key={c.id}>
        <summary>{c.id}　{c.question}　· 权重 {c.weight}</summary>
        {([['前提',c.premise],['触发',c.trigger],['结果',c.result]] as const).map(([label,e])=>
          <div key={label} className="semantic-unit">
            <div><b>{label} · 第 {e.paragraph} 段</b><button onClick={()=>locate(e.start,e.end,e.quote)}><LocateFixed/>定位原文</button></div>
            <p>{e.action}</p><blockquote>{e.quote}</blockquote>
          </div>)}
        <p>AI 复核意见　{c.reason}</p>
      </details>)}
      {!!data.rejected?.length&&<details><summary>未纳入的候选 · {data.rejected.length} 条</summary>
        {data.rejected.map(c=><p key={c.id}>{c.id}　{c.question}　{c.reason}</p>)}</details>}
    </>:<>
      <p>实验准备可选。AI 从原文提取前提、触发和结果，系统定位引文，再由同一模型复核。无需先做小说分析，也无需逐条确认。</p>
      <div className="analysis-actions"><button className="primary" disabled={!data||sending||running||!!error} onClick={start}>
        <Sparkles/>{sending||running?'正在自动标注…':data?.status==='failed'?'重试 AI 标注':'一键 AI 标注'}</button>
        <small>{running?'完成后自动保存，可离开此页。':'最多两次全文调用，成功后固定本版参考集。'}</small></div>
      {data?.error&&<p className="analysis-error" role="alert">上次尝试　{data.error}</p>}
      {!!data?.rejected?.length&&<details><summary>查看排除原因 · {data.rejected.length} 条</summary>
        {data.rejected.map(c=><p key={c.id}>{c.id}　{c.question}　{c.reason}</p>)}</details>}
    </>}
    {error&&<p className="analysis-error" role="alert">{error} <button onClick={()=>{setError('');setRefresh(n=>n+1)}}>刷新标注状态</button></p>}
  </section>
}
