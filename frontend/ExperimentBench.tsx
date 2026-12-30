import {useEffect, useRef, useState} from 'react'
import {Download, ExternalLink, FlaskConical, Play, Upload} from 'lucide-react'
import {aggregateExperiment, experimentLatex, parseExperiment, type Experiment} from './experimentResults'

const template:Experiment={protocol:{dataset:'填写测试集名称与版本',split:'填写测试子集',evaluator:'ViCLIP（填写 checkpoint 与版本）',
  settings:'填写输入范围、生成后端、采样、时长预算与失败处理规则'},results:[]}

function download(name:string,text:string) {
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  const link=document.createElement('a')
  link.href=url
  link.download=name
  link.click()
  window.setTimeout(()=>URL.revokeObjectURL(url),1000)
}

type Measurement={status:'idle'|'running'|'ready'|'failed';file:string;done?:number;total?:number;error?:string;
  result?:{metrics:Record<'cc'|'ic'|'gc',{value:number|null;pairs:number}>;shots:number;scenes:number;evaluator:string;sampling:string}}

export default function ExperimentBench({base}:{base:string}) {
  const [experiment,setExperiment]=useState<Experiment>()
  const [error,setError]=useState('')
  const [measurement,setMeasurement]=useState<Measurement>()
  const [measurementError,setMeasurementError]=useState('')
  const [starting,setStarting]=useState(false)
  const input=useRef<HTMLInputElement>(null)
  const summary=experiment&&aggregateExperiment(experiment)
  const running=measurement?.status==='running'

  async function measure(method:'GET'|'POST',signal?:AbortSignal) {
    const response=await fetch(`${base}/consistency`,{method,signal})
    const data=await response.json()
    if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'暂时无法读取评测状态。')
    if(!signal?.aborted){setMeasurement(data);setMeasurementError('')}
  }

  useEffect(()=>{
    const controller=new AbortController()
    const refresh=()=>measure('GET',controller.signal).catch(e=>{if(!controller.signal.aborted)setMeasurementError(e.message)})
    void refresh()
    const timer=running?window.setInterval(refresh,2500):undefined
    return ()=>{controller.abort();window.clearInterval(timer)}
  },[base,running])

  async function start() {
    setStarting(true);setMeasurementError('')
    try {await measure('POST')}
    catch(e){setMeasurementError(e instanceof Error?e.message:'评测启动失败。')}
    finally {setStarting(false)}
  }

  async function load(file:File) {
    try {
      setExperiment(parseExperiment(JSON.parse(await file.text())))
      setError('')
    } catch(e) {
      setError(e instanceof SyntaxError?'请选择符合模板的 JSON 文件。':e instanceof Error?e.message:'读取结果失败。')
    }
  }

  return <section className="experiment-bench" aria-label="基线实验">
    <header className="experiment-heading">
      <div><h2><FlaskConical/>基线实验</h2><p>测量本集成片的一致性，或导入同一测试集的实测结果。</p></div>
      <div className="row">
        <button onClick={()=>download('baseline-results.template.json',JSON.stringify(template,null,2)+'\n')}><Download/>结果模板</button>
        <button className="primary" onClick={()=>input.current?.click()}><Upload/>导入评测结果</button>
      </div>
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={e=>{
        const file=e.target.files?.[0]
        if(file)void load(file)
        e.target.value=''
      }}/>
    </header>
    <div className="experiment-panel">
      <div className="row experiment-table-heading"><h3>当前成片 · ViCLIP 单样本测量</h3>
        <button className="primary right" disabled={!measurement||running||starting} onClick={()=>void start()}>
          <Play/>{running||starting?'正在测量…':measurement?.result?'重新测量':'测当前成片'}</button>
      </div>
      {measurementError&&<p className="negative" role="alert">{measurementError}</p>}
      {measurement?.status==='failed'&&<p className="negative" role="alert">{measurement.error}</p>}
      {running&&<p role="status">{measurement.total?`已提取 ${measurement.done} / ${measurement.total} 个镜头的特征。`:'正在检测成片的镜头切点。'}</p>}
      {measurement?.result&&<>
        <div className="experiment-table-scroll"><table aria-label="当前成片的单样本结果">
          <thead><tr><th scope="col">跨场 CC ↑</th><th scope="col">场内 IC ↑</th><th scope="col">全局 GC ↑</th></tr></thead>
          <tbody><tr>{(['cc','ic','gc'] as const).map(metric=>{const score=measurement.result!.metrics[metric];return <td key={metric}>{score.value?.toFixed(4)??'—'} （{score.pairs} 对）</td>})}</tr></tbody>
        </table></div>
        <p>{measurement.result.scenes} 个场景，自动识别 {measurement.result.shots} 个镜头。{measurement.result.sampling}。</p>
        <button onClick={()=>download('episode-viclip-consistency.json',JSON.stringify(measurement,null,2)+'\n')}><Download/>下载本集测量记录</button>
      </>}
      <p>本次测量仅反映一集成片的视觉特征相似度。比较不同方法时，请统一样本、切镜规则和评测器，另行核对剧情因果与人物状态。</p>
    </div>
    <div className="experiment-panel">
      <div className="row experiment-table-heading"><h3>多方法三线表</h3>
        <button className="right" disabled={!summary?.comparable||!!error} onClick={()=>{
          if(experiment)download('video-baselines.tex',experimentLatex(experiment))
        }}><Download/>导出三线表</button>
      </div>
      {error&&<p className="negative" role="alert">{error}</p>}
      {experiment&&<dl className="experiment-protocol">
        <div><dt>测试集</dt><dd>{experiment.protocol.dataset} / {experiment.protocol.split}</dd></div>
        <div><dt>评测器</dt><dd>{experiment.protocol.evaluator}</dd></div>
        <div><dt>运行设置</dt><dd>{experiment.protocol.settings}</dd></div>
      </dl>}
      <div className="experiment-table-scroll"><table>
        <thead><tr><th scope="col">方法</th><th scope="col">样本数</th><th scope="col">跨场 CC ↑</th><th scope="col">场内 IC ↑</th><th scope="col">全局 GC ↑</th></tr></thead>
        <tbody>{summary?.rows.map(row=><tr key={row.method}><th scope="row">{row.method}</th><td>{row.count}</td>
          <td>{summary.comparable?row.cc.toFixed(4):'—'}</td><td>{summary.comparable?row.ic.toFixed(4):'—'}</td>
          <td>{summary.comparable?row.gc.toFixed(4):'—'}</td></tr>)??<tr><td colSpan={5}>等待导入实测结果</td></tr>}</tbody>
      </table></div>
      {summary&&!summary.comparable&&<p role="status">至少两种方法需要覆盖相同的样本编号。{summary.rows.filter(row=>row.missing.length).map(row=>`${row.method} 缺 ${row.missing.length} 个样本。`).join(' ')}</p>}
    </div>
    <details className="experiment-panel"><summary>结果文件格式与评测口径</summary>
      <p>每条结果填写 <code>method</code>、<code>caseId</code>、<code>cc</code>、<code>ic</code>、<code>gc</code>。同一方法的同一样本只保留一条汇总结果。各方法的均值按故事等权计算。</p>
      <p>生成时固定测试输入和评测器。使用统一后端时，记录模型与预算。使用各方法默认后端时，记录各自的模型，并将结果作为端到端系统对比。</p>
      <div className="row">
        <a href="https://github.com/Vchitect/VBench/tree/master/vbench2_beta_long" target="_blank" rel="noreferrer">VBench-Long 评测工具 <ExternalLink size={13}/></a></div>
    </details>
  </section>
}
