import {useState} from 'react'
import {ChevronRight, Link2, LockKeyhole, RefreshCw} from 'lucide-react'
import './causal.css'

type Beat={action:string;source:string;importance:number;scene:number}
type Allocation={
  slots:number;seconds:number;budget:number;minimum:number;locked:string[]
  mapping:Record<string,number[]>;weight:number;total_weight:number;omitted:string[]
}
export type CausalPlan={
  draft:{beats:Record<string,Beat>}; chains:{id:string;title:string;weight:number;ids:string[]}[]
  allocation:Allocation;history:Allocation[];writer_model:string;link_model:string
}
type Props={
  plan:CausalPlan;editable:boolean;busy:boolean
  checks:{id:string;retained:boolean}[]
  showSource:(id:string)=>React.ReactNode
  shot:(n:number)=>void; available:Set<number>
  allocate:(slots:number,seconds:number,locks:string[])=>void
  dirty:(pending:boolean)=>void
}

const roles=['前提','触发','结果']
const range=(ns:number[])=>ns.length===1?ns[0]:ns[0]+'–'+ns[ns.length-1]
export default function CausalPanel({plan,editable,busy,checks,showSource,shot,available,allocate,dirty}:Props){
  const a=plan.allocation, beats=plan.draft.beats
  const [slots,setSlots]=useState(a.slots)
  const [seconds,setSeconds]=useState(a.seconds)
  const [locks,setLocks]=useState(a.locked)
  const selected=(id:string)=>!!a.mapping[id]
  const count=plan.chains.filter(c=>c.ids.every(selected)).length
  const verdicts=new Map(checks.map(c=>[c.id,c.retained]))
  const wanted=new Set(plan.chains.filter(c=>locks.includes(c.id)).flatMap(c=>c.ids))
  const allScenes=new Set(Object.values(beats).map(b=>b.scene))
  const minimum=wanted.size+allScenes.size-new Set([...wanted].map(k=>beats[k].scene)).size
  const changed=(n:number,s:number,l:string[])=>n!==a.slots||s!==a.seconds||l.join()!==a.locked.join()
  const pending=changed(slots,seconds,locks)
  const valid=Number.isInteger(slots)&&slots>=minimum&&slots<=240&&Number.isInteger(seconds)&&seconds>=4&&seconds<=12
  function update(n:number,s:number,l:string[]){
    setSlots(n);setSeconds(s);setLocks(l)
    dirty(changed(n,s,l))
  }
  return <section className="causal-panel" aria-label="因果链与时长预算">
    <div className="row"><h3><Link2/>跨场景因果链</h3>
      <span className="right">已排全 {count} / {plan.chains.length} 条　整链权重 {a.weight} / {a.total_weight}</span>
    </div>
    <p>已分配 {a.slots} 镜 × {a.seconds} 秒，共 {a.budget} 秒。每场至少一镜，共享动作只占一次预算。排全仅表示三个环节都分配了镜头，实际表达仍需核对。</p>
    {editable&&<div className="causal-budget">
      <label>总镜头数<input type="number" min={2} max={240} value={slots||''} disabled={busy}
        onChange={e=>update(Number(e.target.value),seconds,locks)}/></label>
      <label>每镜秒数<input type="number" min={4} max={12} value={seconds||''} disabled={busy}
        onChange={e=>update(slots,Number(e.target.value),locks)}/></label>
      <div><b>{slots*seconds} 秒</b><small>锁定 {locks.length} 条 · 至少 {minimum} 镜</small></div>
      <button disabled={busy||!pending||!valid} onClick={()=>allocate(slots,seconds,locks)}><RefreshCw/>应用分配</button>
      {pending&&<button disabled={busy} onClick={()=>update(a.slots,a.seconds,a.locked)}>撤销更改</button>}
    </div>}
    {editable&&<small className={!valid?'negative':''} role="status">{slots<minimum?'还差 '+(minimum-slots)+' 镜，请增加镜数或解除部分锁定。':
      !valid?'镜数为 2–240 的整数，每镜 4–12 秒。':pending?'下方仍为已保存的分配。应用后请重新确认剧本。':'可锁定必须保留的关系。本地重新分配不调用模型，开始生成分镜后预算固定。'}</small>}
    {!plan.chains.length&&<p>未识别出可靠的跨场因果链，当前按单项重要度分配。请核对原文和候选动作。</p>}
    {a.slots>Object.keys(beats).length&&<p>候选动作都已分配。另有 {a.slots-Object.keys(beats).length} 镜用于展开已有动作，可检查是否需要缩短时长。</p>}
    {plan.chains.map(c=>{
      const missing=c.ids.filter(k=>!selected(k))
      return <div className="chain" key={c.id}>
        <div className="row"><b>{c.id}　{c.title}</b><small>权重 {c.weight}</small>
          <span className={'right '+(missing.length?'negative':'positive')}>{missing.length?'缺 '+missing.length+' 项':'已排全'}</span>
          {editable?<label className="row"><input type="checkbox" checked={locks.includes(c.id)} disabled={busy}
            onChange={e=>update(slots,seconds,e.target.checked?[...locks,c.id].sort():locks.filter(k=>k!==c.id))}/>锁定</label>
            :a.locked.includes(c.id)&&<LockKeyhole aria-label="已锁定"/>}
        </div>
        <div className="chain-steps">{c.ids.map((key,i)=>{
          const b=beats[key], ns=a.mapping[key]
          return <div key={key} className={ns?'':'unplanned'}>
            <small>{roles[i]} <ChevronRight/> 第 {b.scene} 场</small>
            <p>{b.action}</p>
            {!ns?<span className="negative">预算内未选</span>:available.has(ns[0])?
              <button onClick={()=>shot(ns[0])}>镜 {range(ns)} ↗</button>:<b>镜 {range(ns)}</b>}
            {verdicts.has(key)&&<small>{verdicts.get(key)?'文字单项已保留':'文字单项遗漏'}</small>}
            <details><summary>依据 · {b.source}</summary>{showSource(b.source)}</details>
          </div>
        })}</div>
      </div>
    })}
    <details><summary>全部候选动作 · 共 {Object.keys(beats).length} 项，未选 {a.omitted.length} 项</summary>
      {Object.entries(beats).map(([id,b])=><details key={id}>
        <summary>第 {b.scene} 场　{id} · 权重 {b.importance} · {selected(id)?'镜 '+range(a.mapping[id]):'未选'}　{b.action}</summary>
        {showSource(b.source)}
      </details>)}
    </details>
    <details><summary>分配记录 · {plan.history.length} 版</summary>
      <p>分场编剧 · {plan.writer_model}　因果分析 · {plan.link_model}</p>
      {plan.history.map((v,i)=><p key={i}>第 {i+1} 版　{v.slots} 镜 × {v.seconds} 秒　整链权重 {v.weight}/{v.total_weight}　锁定 {v.locked.join('、')||'无'}</p>)}
    </details>
  </section>
}
