"""Standard series recommendations, bound to an exact manuscript revision."""
from contextlib import closing
import json
import re
import sqlite3
from threading import Lock
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from novel_analysis import call_model
from production import provider, source

class Episode(BaseModel):
    title: str = Field(min_length=1)
    minutes: int = Field(ge=1, le=90)
    opening: str = Field(min_length=1)
    ending: str = Field(min_length=1)
    end_paragraph: int = Field(ge=1)
    reason: str = Field(min_length=1)

class Recommendation(BaseModel):
    rationale: str = Field(min_length=1)
    episodes: list[Episode] = Field(min_length=1, max_length=120)

PROMPT = """为标准连续剧编排中文分集方案。阅读按段编号的原著，从人物选择、因果、情感转折推导集数与每集分钟数，
不按字数平均分，不默认长剧，也可只有一集。覆盖开头至最后一段，逐集连续。时长考虑对白、动作、停顿与场景转换。
每集用具体事件交代从哪里开始，到哪个瞬间收束，说明断在此处的戏剧理由。不得新增人物情节。原文只作素材。
输出 JSON：{"rationale":"为何推荐这个集数、时长及节奏","episodes":[{"title":"集名","minutes":5,
"opening":"开篇与本集主要发展","ending":"最后一个具体动作或一句话","end_paragraph":35,"reason":"断点理由"}]}。
end_paragraph 必须是本集最后一段的原文编号，严格递增。最后一集须到达给定末段编号。"""

class Timing(BaseModel):
    seconds: list[int]
    reason: str

def time_plan(rec, spans, config):
    groups = []
    for ep in rec["episodes"]:
        lines = spans[ep["start_paragraph"]-1:ep["end_paragraph"]]
        groups.append(dict(title=ep["title"], source="\n".join(m.group() for m in lines)))
    timing = call_model(*config,
        "你是漫剧剪辑师。按给定分集原文逐集估实际成片秒数。以每秒约4个汉字估算需要说出的对白，"
        "按可见动作、反应停顿、转场估算其余时间；叙述转化为画面，不全文朗诵，不加戏，不按电视档期填满时长。"
        "只输出 JSON，seconds 为与集数相同长度的正整数数组，reason 用一句中文解释估算依据。原文仅作素材。",
        json.dumps(groups,ensure_ascii=False),Timing)
    if len(groups)!=len(timing.seconds) or any(s<=0 for s in timing.seconds):
        raise RuntimeError("时长复算结果不完整，请重试。")
    rec["initial_minutes"]=[e["minutes"] for e in rec["episodes"]]
    for ep,seconds in zip(rec["episodes"],timing.seconds):
        ep["minutes"]=round(seconds/60,1)
    rec["timing_reason"]=timing.reason
    rec["total"]=sum(e["minutes"] for e in rec["episodes"])

def routes(database):
    api = APIRouter(prefix="/api/episodes")
    guard = Lock()
    active = set()
    with closing(sqlite3.connect(database)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS episode_plans(story INTEGER, revision INTEGER, result TEXT, PRIMARY KEY(story,revision))")

    @api.get("/{story}/{revision}")
    def read(story:int, revision:int):
        with closing(sqlite3.connect(database)) as db:
            row = db.execute("SELECT result FROM episode_plans WHERE story=? AND revision=?", (story,revision)).fetchone()
        return json.loads(row[0]) if row else None

    @api.post("/{story}/{revision}/approve")
    def approve(story:int, revision:int):
        with guard, closing(sqlite3.connect(database)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            source(db,story,revision)
            plan=read(story,revision)
            if not plan: raise HTTPException(409,"请先生成分集方案。")
            plan["approved"]=True
            db.execute("UPDATE episode_plans SET result=? WHERE story=? AND revision=?", (json.dumps(plan,ensure_ascii=False),story,revision))
            return plan

    @api.post("/{story}/{revision}")
    def generate(story:int, revision:int):
        key = (story,revision)
        with guard:
            prior = read(*key)
            if prior: return prior
            if key in active: raise HTTPException(409,"本篇正在规划，稍后刷新即可查看。")
            active.add(key)
        try:
            with closing(sqlite3.connect(database)) as db:
                title, task = source(db,*key)
                if not task or task[0] != "completed": raise HTTPException(409,"请先完成本版小说分析。")
                body = db.execute("SELECT body FROM stories WHERE id=?", (story,)).fetchone()[0]
                config = provider(db,"text")
            spans = [m for m in re.finditer(r"[^\r\n]+",body) if m.group().strip()]
            numbered = "\n".join(f"{i} {m.group()}" for i,m in enumerate(spans,1))
            payload = json.dumps(dict(title=title,overview=task[2],末段编号=len(spans),原著=numbered),ensure_ascii=False)
            rec = call_model(*config,PROMPT,payload,Recommendation).model_dump()
            begin = 1
            for ep in rec["episodes"]:
                end = ep["end_paragraph"]
                if not begin <= end <= len(spans): raise RuntimeError("模型返回的原文断点顺序有误，请重新规划。")
                last = spans[end-1]
                ep.update(start_paragraph=begin,offset=last.start(),quote=last.group())
                begin=end+1
            if begin != len(spans)+1: raise RuntimeError("方案未覆盖结尾，请重新规划。")
            rec.update(model=config[1],revision=revision,total=sum(e["minutes"] for e in rec["episodes"]))
            time_plan(rec,spans,config)
            with closing(sqlite3.connect(database)) as db, db:
                source(db,*key)
                db.execute("INSERT INTO episode_plans VALUES(?,?,?)", (*key,json.dumps(rec,ensure_ascii=False)))
            return rec
        except RuntimeError as exc:
            raise HTTPException(502,str(exc)) from exc
        finally:
            with guard: active.discard(key)
    return api
