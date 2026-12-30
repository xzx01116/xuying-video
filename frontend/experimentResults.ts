export type EvaluationProtocol = {dataset:string; split:string; evaluator:string; settings:string}
type Result = {method:string; caseId:string; cc:number; ic:number; gc:number}
export type Experiment = {protocol:EvaluationProtocol; results:Result[]}

const metrics = ['cc','ic','gc'] as const
const protocolFields = ['dataset','split','evaluator','settings'] as const

function object(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('结果文件应包含 protocol 和 results。')
  return value as Record<string,unknown>
}

function required(value:unknown,label:string) {
  if(typeof value!=='string'||!value.trim())throw Error(`${label}不能为空。`)
  return value.trim()
}

export function parseExperiment(value:unknown):Experiment {
  const data=object(value)
  const details=object(data.protocol)
  const protocol=Object.fromEntries(protocolFields.map(key=>[key,required(details[key],`protocol.${key}`)])) as EvaluationProtocol
  if(!Array.isArray(data.results)||!data.results.length)throw Error('results 里需要填写逐样本实测结果。')
  const seen=new Map<string,Set<string>>()
  const results=data.results.map((line,i)=>{
    const row=object(line)
    const method=required(row.method,`第 ${i+1} 行方法名`)
    const caseId=required(row.caseId,`第 ${i+1} 行样本编号`)
    const cases=seen.get(method)??new Set<string>()
    if(cases.has(caseId))throw Error(`${method} 的样本 ${caseId} 重复。请先按统一规则汇总重复运行。`)
    cases.add(caseId)
    seen.set(method,cases)
    const scores=metrics.map(key=>{
      const score=row[key]
      if(typeof score!=='number'||!Number.isFinite(score)||score< -1||score>1)
        throw Error(`第 ${i+1} 行 ${key.toUpperCase()} 必须是 −1 到 1 之间的余弦相似度。`)
      return score
    })
    return {method,caseId,cc:scores[0],ic:scores[1],gc:scores[2]}
  })
  return {protocol,results}
}

export function aggregateExperiment(experiment:Experiment) {
  const byMethod=new Map<string,Result[]>()
  const cases=new Set(experiment.results.map(row=>row.caseId))
  for(const row of experiment.results) {
    const rows=byMethod.get(row.method)??[]
    rows.push(row)
    byMethod.set(row.method,rows)
  }
  const rows=[...byMethod].map(([method,items])=>{
    const present=new Set(items.map(item=>item.caseId))
    const missing=[...cases].filter(id=>!present.has(id))
    const mean=(key:typeof metrics[number])=>items.reduce((sum,item)=>sum+item[key],0)/items.length
    return {method,count:items.length,missing,cc:mean('cc'),ic:mean('ic'),gc:mean('gc')}
  })
  return {rows,comparable:rows.length>=2&&rows.every(row=>!row.missing.length)}
}

function escapeLatex(text:string) {
  const escaped:Record<string,string>={'\\':'\\textbackslash{}','&':'\\&','%':'\\%','$':'\\$','#':'\\#','_':'\\_','{':'\\{','}':'\\}','~':'\\textasciitilde{}','^':'\\textasciicircum{}'}
  return text.replace(/[\\&%$#_{}~^]/g,char=>escaped[char]).replace(/\s+/g,' ')
}

export function experimentLatex(experiment:Experiment) {
  const {rows,comparable}=aggregateExperiment(experiment)
  if(!comparable)throw Error('至少两种方法使用完全相同的样本后才能导出。')
  const {dataset,split,evaluator,settings}=experiment.protocol
  return [
    '% Requires \\usepackage{booktabs}.',
    '\\begin{table}[htbp]', '\\centering',
    `\\caption{${escapeLatex(dataset)} (${escapeLatex(split)}) 一致性对比}`, '\\begin{tabular}{lrrrr}',
    '\\toprule', '方法 & 样本数 & CC $\\uparrow$ & IC $\\uparrow$ & GC $\\uparrow$ \\\\', '\\midrule',
    ...rows.map(row=>`${escapeLatex(row.method)} & ${row.count} & ${row.cc.toFixed(4)} & ${row.ic.toFixed(4)} & ${row.gc.toFixed(4)} \\\\`),
    '\\bottomrule', '\\end{tabular}',
    `\\par\\small 评测器：${escapeLatex(evaluator)}。设置：${escapeLatex(settings)}`, '\\end{table}', ''
  ].join('\n')
}
