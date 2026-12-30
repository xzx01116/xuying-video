import {useEffect,useState} from 'react'

export type Episode={title:string;minutes:number;opening:string;ending:string;reason:string;start_paragraph:number;end_paragraph:number;offset:number;quote:string}
type Plan={approved?:boolean;timing_reason?:string;rationale:string;episodes:Episode[];model:string;total:number}
export default function Episodes({story,revision,locate,select}:{select?:(n:number,e:Episode)=>void;story:number;revision:number;locate:(a:number,b:number,q:string)=>void}){
  const url='/api/episodes/'+story+'/'+revision
  const [plan,setPlan]=useState<Plan|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  async function load(generate=false){
    setBusy(true);setError('')
    try{
      const r=await fetch(url,{method:generate?'POST':'GET'})
      const value=await r.json()
      if(!r.ok)throw Error(value.detail||'读取失败')
      setPlan(value)
    }catch(e){setError(e instanceof Error?e.message:'连接失败')}
    finally{setBusy(false)}
  }
  useEffect(()=>{load()},[url])
  return <section className="analysis-card episode-plan">
    <h2>全剧分集方案</h2><small>标准连续剧 · {plan?.approved?"方案已确认":"待讨论"}</small>
    {plan?<><h3>{plan.episodes.length} 集 · 预计 {plan.total} 分钟</h3><details><summary>查看分集与时长依据</summary><p>{plan.rationale}</p><p>{plan.timing_reason}</p></details>
      {select&&!plan.approved&&<button className="primary" disabled={busy} onClick={async()=>{
        setBusy(true);setError('')
        try{const r=await fetch(url+'/approve',{method:'POST'});if(!r.ok)throw Error('确认失败，请刷新重试');setPlan(await r.json())}
        catch(e){setError(e instanceof Error?e.message:'确认失败')}finally{setBusy(false)}
      }}>确认这 {plan.episodes.length} 集的方案</button>}
      {plan.episodes.map((e,i)=><details key={i} open={!!select||i===0}><summary>第 {i+1} 集　{e.title}　·　约 {e.minutes} 分钟</summary>
        <p>{e.opening}</p><p><b>本集收尾</b>{e.ending}</p><p>{e.reason}</p>
        <button onClick={()=>locate(e.offset,e.offset+Array.from(e.quote).length,e.quote)}>查看原文断点 · 第 {e.end_paragraph} 段</button>
      {select&&plan.approved&&<button className="primary" onClick={()=>select(i+1,e)}>进入第 {i+1} 集制作</button>}</details>)}<small>{plan.model} · 原文版本 {revision}</small></>:
    <><p>根据原文的转折推荐集数、每集时长和收尾位置。生成时会将原文发送给已配置的文本模型。</p>
      <button className="primary" disabled={busy} onClick={()=>load(true)}>{busy?'正在读取或规划…':'生成分集建议'}</button></>}
    {error&&<p role="alert">{error} <button onClick={()=>load()}>刷新方案</button></p>}
  </section>
}
