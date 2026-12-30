"""Offline reference workflow, isolated from production data."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os
import sqlite3
import json
from contextlib import closing
from fastapi.testclient import TestClient

with TemporaryDirectory() as temp:
    os.environ["DDW_DATABASE"] = str(Path(temp)/"mock.sqlite3")
    from server import app, DB
    import causal_reference as ref

    client = TestClient(app)
    text = "🗝门锁上了。\r\n小林找到了钥匙。\n小林打开了门。"
    story = client.post("/api/stories",json=dict(title="功能测试",body=text)).json()
    url = f"/api/causal-reference/{story['id']}/1"
    assert client.get(url).json()["status"] == "idle"
    assert client.post(url).status_code == 400
    client.put("/api/models/text",json=dict(model="offline",base="https://example.invalid/v1")).raise_for_status()
    def point(n):
        return dict(action="行动"+str(n),ref=n)
    chain = dict(question="为什么能进门？",weight=3,premise=point(1),trigger=point(2),result=point(3))
    candidates = ref.Candidates(chains=[chain, chain, dict(chain,trigger=point(404))])
    repeated = ref.source_index("跑！跑！\n看门。")
    assert repeated[1]["quote"]==repeated[2]["quote"] and repeated[1]["start"]!=repeated[2]["start"]
    assert len(ref.ground(repeated,candidates)[0])==1
    with patch("causal_reference.call_model",return_value=ref.Candidates(chains=[dict(chain,trigger=point(404))])):
        client.post(url).raise_for_status()
        assert "不存在" in client.get(url).json()["rejected"][0]["reason"]
    with patch("causal_reference.call_model",side_effect=[candidates, ref.Decisions(checks=[])]) as model:
        client.post(url).raise_for_status()
        assert client.get(url).json()["status"]=="failed"
    decisions = ref.Decisions(checks=[dict(id="R01",keep=True,reason="模拟判断")])
    with patch("causal_reference.call_model",side_effect=[candidates,decisions]) as model:
        client.post(url).raise_for_status()
        data = client.get(url).json()
        assert data["status"]=="ready" and len(data["rejected"])==2
        assert len(data["chains"])==1 and not data["human_reviewed"]
        for role in ref.ROLES:
            e=data["chains"][0][role]
            assert text[e["start"]:e["end"]]==e["quote"]
        assert client.post(url).json()==data and model.call_count==2
        assert json.loads(model.call_args_list[0].args[4])[2]==[3,3,"小林打开了门。"]
    with closing(sqlite3.connect(DB)) as db:
        assert not db.execute("select * from analysis_jobs").fetchall()
    client.post("/api/stories",json=dict(story,body=text+"变更")).raise_for_status()
    assert client.get(url).status_code==409
    assert client.get(url[:-1]+"2").json()["status"]=="idle"
    print("Reference workflow passed")
