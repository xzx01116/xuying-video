"""Grounded narrative beats and exact selection under a fixed shot budget."""
from itertools import combinations
from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=650)]
Weight = Annotated[int, Field(ge=1, le=3)]
MAX_CHAINS = 12
MAX_SHOTS = 240


class Beat(BaseModel):
    source: Text
    action: Text
    importance: Weight


class CandidateScene(BaseModel):
    title: Text
    setting: Text
    cast: list[Text]
    beats: list[Beat] = Field(min_length=1, max_length=12)


class Actor(BaseModel):
    name: Text
    role: Text
    look: Text


class Draft(BaseModel):
    logline: Text
    cast: list[Actor] = Field(min_length=1, max_length=24)
    scenes: list[CandidateScene] = Field(min_length=2, max_length=24)


class Link(BaseModel):
    title: Text
    premise: Text
    trigger: Text
    result: Text
    weight: Weight


class Links(BaseModel):
    chains: list[Link] = Field(max_length=MAX_CHAINS)


BREAKDOWN = """
你是小说改编的分场编剧。根据原文和语义单元，先列出可供剪辑的候选动作，不做最终取舍。
按观众看到的顺序设定 2 至给定场数上限个场景，每场 1 至 12 个动作，场内按先后排。
每个动作是可在一镜中呈现的一件事，写明人物、行为、必要台词。将前提、触发行为和结果拆开。
source 必须照抄支持该动作的事实编号，允许把同一条复合事实拆为不同动作，不能重复动作或编造事实。
重要度 1 细节、2 支撑、3 核心。保留有意义的候选细节，超出时长的取舍由下游处理。
悬念按原文揭示顺序编排，不提前剧透。场景人物取自角色表，沿用已确认外观。
{"logline":"故事主线","cast":[{"name":"姓名","role":"动机","look":"外观"}],
"scenes":[{"title":"场名","setting":"时间地点","cast":["姓名"],
"beats":[{"source":"C0001-S001","action":"可见动作或可听对白","importance":2}]}]}
"""

LINK = """
你是因果分析员。审核编剧提交的动作及原文依据，提取确实能解释后续行为的跨场景因果链。
每条链拥有三个不同的动作编号，至少跨两个场景。premise 是前提，trigger 是触发动作，result 是结果。
只填提供的 B 编号，不改写、不新建动作。按逻辑角色填编号，倒叙仍保持原有呈现位置。
不同链可共享动作；同一件事不要重复计分。不能仅因时间前后就判断为因果。
title 用一句话解释因果关系，权重 1 次要、2 重要、3 主线。最多 12 条。确无跨场因果时返回空数组。
{"chains":[{"title":"为何发生转折","premise":"B001","trigger":"B003","result":"B006","weight":3}]}
"""


def index_draft(draft, sources, max_scenes):
    if len(draft.scenes) > max_scenes:
        raise RuntimeError(f"编剧返回 {len(draft.scenes)} 场，超过 {max_scenes} 场的上限，请重试规划。")
    actors = {actor.name for actor in draft.cast}
    beats, scenes, seen = {}, [], set()
    for number, scene in enumerate(draft.scenes, 1):
        if not set(scene.cast) <= actors:
            raise RuntimeError(f"第 {number} 场存在角色表之外的人物，请重试规划。")
        ids = []
        for b in scene.beats:
            if b.source not in sources:
                raise RuntimeError(f"第 {number} 场引用了不存在的事实 {b.source}，请重试规划。")
            if (b.source, b.action) in seen:
                raise RuntimeError(f"第 {number} 场存在重复动作，请重试规划。")
            seen.add((b.source, b.action))
            key = f"B{len(beats)+1:03d}"
            ids.append(key)
            beats[key] = dict(b.model_dump(), scene=number)
        scenes.append(dict(scene.model_dump(exclude={"beats"}), ids=ids))
    return dict(logline=draft.logline, cast=[a.model_dump() for a in draft.cast],
                scenes=scenes, beats=beats)


def validate_links(links, beats):
    chains, seen = [], set()
    for i, link in enumerate(links.chains, 1):
        ids = [link.premise, link.trigger, link.result]
        key = frozenset(ids)
        if len(key) != 3 or not key <= beats.keys():
            raise RuntimeError(f"第 {i} 条因果链存在无效或重复动作，请重试规划。")
        if len({beats[k]["scene"] for k in ids}) < 2:
            raise RuntimeError(f"第 {i} 条因果链未跨场，请重试规划。")
        if key in seen:
            raise RuntimeError(f"第 {i} 条因果链重复，请重试规划。")
        seen.add(key)
        chains.append(dict(id=f"L{i:02d}", title=link.title, weight=link.weight, ids=ids))
    return chains


def select(draft, chains, slots, locks):
    """Maximize completed-chain weight, then distinct beat weight.

    Each beat costs one slot at its fixed scene/position. Enumerate all chain
    subsets, then fill uncovered scenes and spare slots by descending weight.
    For any feasible optimum its complete chain set occurs in this enumeration.
    """
    beats = draft["beats"]
    ordered = sorted(beats, key=lambda k: (-beats[k]["importance"], k))
    requirements = {c["id"]: set(c["ids"]) for c in chains}
    if len(chains) > MAX_CHAINS or not 2 <= slots <= MAX_SHOTS:
        raise ValueError("因果链或镜头数量超出支持范围。")
    if not set(locks) <= requirements.keys():
        raise ValueError("锁定的因果链不存在，请刷新。")
    must = set().union(*(requirements[k] for k in locks))
    anchors = [min(s["ids"], key=lambda k: (-beats[k]["importance"], k)) for s in draft["scenes"]]

    def cover(required):
        covered = {beats[k]["scene"] for k in required}
        return required | {key for i, key in enumerate(anchors, 1) if i not in covered}

    minimum = len(cover(must))
    if slots < minimum:
        raise ValueError(f"每场至少一镜并满足锁定项需要 {minimum} 镜，尚差 {minimum-slots} 镜。请增加镜数或解除部分锁定。")
    free = [k for k in requirements if k not in locks]
    best_score = (-1, -1)
    for n in range(len(free)+1):
        for subset in combinations(free, n):
            choice = cover(must.union(*(requirements[k] for k in subset)))
            if len(choice) > slots:
                continue
            for k in ordered:
                if len(choice) == slots:
                    break
                choice.add(k)
            value = sum(c["weight"] for c in chains if requirements[c["id"]] <= choice)
            score = (value, sum(beats[k]["importance"] for k in choice))
            if score > best_score:
                best_score, selected = score, choice
    return selected, best_score, minimum


def arrange(project, slots, seconds, locks):
    """Recompute only before boarding. Preserve all candidates and their original IDs."""
    if any(s["shots"] for s in project["scenes"]):
        raise ValueError("已有分镜，不能重新分配。请新建制作方案。")
    plan = project["causal"]
    draft, chains = plan["draft"], plan["chains"]
    selected, score, minimum = select(draft, chains, slots, locks)
    beats = draft["beats"]
    # One compact slot per selected beat. Extra slots expand beats in place.
    counts = {k: 1 for k in beats if k in selected}
    for _ in range(slots-len(counts)):
        k = max(counts, key=lambda k: beats[k]["importance"]/(counts[k]+1))
        counts[k] += 1
    scenes, mapping, cursor = [], {}, 1
    for i, s in enumerate(draft["scenes"], 1):
        ids = [k for k in s["ids"] if k in selected]
        groups = []
        for k in ids:
            mapping[k] = list(range(cursor, cursor+counts[k]))
            cursor += counts[k]
            groups.extend([[k] for _ in range(counts[k])])
        scenes.append(dict(title=s["title"], setting=s["setting"], cast=s["cast"], number=i,
                           script="\n".join(beats[k]["action"] for k in ids), targets=ids,
                           groups=groups, shots=[], checks=[], history=[]))
    snapshot = dict(slots=slots, seconds=seconds, budget=slots*seconds, minimum=minimum,
                    locked=sorted(set(locks)), mapping=mapping, weight=score[0],
                    total_weight=sum(c["weight"] for c in chains), beat_weight=score[1],
                    omitted=[k for k in beats if k not in selected])
    plan["allocation"] = snapshot
    plan.setdefault("history", []).append(snapshot)
    project["options"].update(shots=slots, seconds=seconds, scenes=len(scenes))
    project.update(scenes=scenes, script_approved=False)


def plan_project(project, config, ask, base):
    options = project["options"]
    trace = project.setdefault("causal", {"version": 1})
    if "draft" not in trace:
        limit = min(24, options["shots"])
        payload = dict(故事=project["title"], 背景=project["overview"], 场数上限=limit,
                       每镜秒数=options["seconds"], 要求=options["brief"],
                       角色=project.get("character_assets", []),
                       事实=[[k, u["importance"], u["content"], u["evidence"]]
                           for k, u in project["units"].items()])
        draft = ask(config, base + BREAKDOWN, payload, Draft)
        trace["draft"] = index_draft(draft, project["units"], limit)
        trace["writer_model"] = config[1]
    draft = trace["draft"]
    beats = draft["beats"]
    material = {k: dict(b, 原文依据=project["units"][b["source"]]["evidence"]) for k,b in beats.items()}
    links = ask(config, base + LINK, material, Links)
    trace["chains"] = validate_links(links, beats)
    trace["link_model"] = config[1]
    cast = [dict(actor) for actor in draft["cast"]]
    for actor in cast:
        asset = next((c for c in project.get("character_assets", [])
                      if actor["name"] in [c["name"], *c["aliases"]]), None)
        if asset:
            actor["look"] = asset["appearance"]+"。"+asset["design"]
    for k,b in beats.items():
        parent = project["units"][b["source"]]
        project["units"][k] = dict(parent, id=k, source=b["source"], content=b["action"],
                                    importance=b["importance"])
    project.update(logline=draft["logline"], cast=cast)
    arrange(project, options["shots"], options["seconds"], [])


def shot_context(project, scene):
    plan = project["causal"]
    mapping = plan["allocation"]["mapping"]
    beats = plan["draft"]["beats"]
    context = []
    for c in plan["chains"]:
        if not set(c["ids"]) <= mapping.keys() or not set(c["ids"]).intersection(scene["targets"]):
            continue
        # Keep later reveals out of the per-scene causal context.
        context.append([dict(作用=role, 动作=beats[k]["action"], 场=beats[k]["scene"], 镜号=mapping[k])
                        for role,k in zip(("前提","触发","结果"), c["ids"])
                        if beats[k]["scene"] <= scene["number"]])
    return context
