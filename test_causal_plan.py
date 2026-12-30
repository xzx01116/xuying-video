"""Offline contract checks. Run independently with the workbench Python."""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient
import causal_plan as cp


def fixture(client, episode=False):
    actions = ["信箱上锁", "路灯熄灭", "小林找到钥匙", "小林取出信", "小林开灯"]
    created = client.post("/api/stories", json={"title":"界面测试", "body":"。".join(actions)}).json()
    client.put("/api/models/text", json={"base":"https://example.invalid/v1","model":"mock"}).raise_for_status()
    from novel_analysis import SegmentAnalysis
    part = SegmentAnalysis(summary="取信", units=[
        dict(category="事件", content=t, evidence=t, importance=2) for t in actions])
    with patch("novel_analysis.call_model", return_value=part):
        client.post(f"/api/analysis/{created['id']}",json={"revision":1}).raise_for_status()
    beats = [dict(action=t,source=f"C0001-S{i:03d}",importance=w)
             for i,(t,w) in enumerate(zip(actions,[1,3,1,1,3]),1)]
    draft = cp.Draft(logline="小林取信",cast=[dict(name="小林",role="收信人",look="蓝衣")],
        scenes=[dict(title="楼外", setting="晚上", cast=["小林"], beats=beats[:2]),
                dict(title="楼道", setting="夜晚", cast=["小林"], beats=beats[2:])])
    links = cp.Links(chains=[
        dict(title="钥匙开锁",premise="B001",trigger="B003",result="B004",weight=3),
        dict(title="开灯看信",premise="B002",trigger="B004",result="B005",weight=1)])
    path = f"/api/studio/{created['id']}/1"
    options = dict(causal=True, shots=3, seconds=6)
    if episode:
        from episodes import Recommendation, Timing
        rec = Recommendation(rationale="单集", episodes=[dict(title="取信",minutes=1,opening="楼外",
                             ending="灯亮",reason="结束",end_paragraph=1)])
        ep_url = f"/api/episodes/{created['id']}/1"
        with patch("episodes.call_model",side_effect=[rec,Timing(seconds=[18],reason="测试")]):
            client.post(ep_url).raise_for_status()
        client.post(ep_url+"/approve").raise_for_status()
        options.update(adaptive=True,episode=1)
    with patch("storyboard.ask", side_effect=[draft,links]) as ask:
        p = client.post(path, json=options).raise_for_status().json()
        assert ask.call_count == 2
    return path+"/"+p["id"]


def verify(client, url):
    import storyboard
    def get():
        return client.get(url).raise_for_status().json()

    def send(action, code=200, **extra):
        body = dict(action=action, version=get()["version"])
        r = client.post(url, json={**body, **extra})
        assert r.status_code == code, r.text[:150]
        return get()

    p = get()
    assert p["status"]=="idle",p["error"]
    a = p["causal"]["allocation"]
    assert a["mapping"] == {"B001":[1],"B003":[2],"B004":[3]} and a["weight"]==3
    assert p["units"]["B003"]["source"]=="C0001-S003"
    assert "小林取出信" not in str(cp.shot_context(p, p["scenes"][0]))
    send("board",409)
    send("allocate",422,slots=3,seconds=5,locked_chains=["bad"])
    send("allocate",422,slots=4,seconds=5,locked_chains=["L01","L02"])
    send("allocate",409,version=0,slots=3,seconds=5)
    assert p == get()
    send("approve_script")
    with patch("storyboard.ask") as model:
        p=send("allocate",slots=3,seconds=5,locked_chains=["L02"])
        assert p["causal"]["allocation"]["mapping"]=={"B002":[1],"B004":[2],"B005":[3]}
        assert not p["script_approved"]
        p=send("allocate",slots=5,seconds=5,locked_chains=["L01","L02"])
        assert p["causal"]["allocation"]["minimum"]==5
        p=send("allocate",slots=38,seconds=4)
        assert len(p["causal"]["history"])==4
        model.assert_not_called()
    send("approve_script")
    fields=dict(camera="近景",visual="信",motion="静止",line="",sound="")
    def draw(config,prompt,data,schema):
        assert "跨场承接" in data and len(data["groups"])<=16
        return storyboard.Board(shots=[fields]*len(data["groups"]))
    with patch("storyboard.ask",side_effect=draw):
        p=send("board")
    assert p["status"]=="idle",p["error"]
    assert p["preflight"]["duration"]==152
    assert [x["number"] for x in p["preflight"]["items"]]==list(range(1,39))
    send("allocate",422,slots=6,seconds=5)
    send("edit",422,number=1,shot=fields,seconds=5)
    with patch("storyboard.ask",side_effect=lambda config,prompt,data,schema: storyboard.Review(
            checks=[dict(id=t["id"],retained=True,reason="模拟",shots=[data["shots"][0]["number"]])
                    for t in data["targets"]])):
        assert send("review")["preflight"]["reviewed"]
    assert not send("edit",number=1,shot=fields)["preflight"]["reviewed"]


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        os.environ["DDW_DATABASE"]=str(Path(tmp)/"test.sqlite3")
        from server import app
        client=TestClient(app)
        verify(client,fixture(client))
        verify(client,fixture(client,episode=True))
        print("Causal planning contract passed")
