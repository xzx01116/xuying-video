"""Standalone, offline integration tests for production. Always use a temporary database."""
from io import BytesIO
import json
import os
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile
import zlib

from fastapi.testclient import TestClient


def fixture():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", 640, 360, 8, 0, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(bytes(641 * 360))) + chunk(b"IEND", b""))


with TemporaryDirectory() as path:
    os.environ["DDW_DATABASE"] = str(Path(path) / "test.sqlite3")
    from server import app
    from novel_analysis import SegmentAnalysis
    import storyboard as board
    import production
    import frames
    from editions import annotate

    client = TestClient(app)
    assert frames.verify(fixture()) == (640, 360, "png")
    quote = "阳光正好洒在他新买的书上"
    seg = dict(start=1, end=len(quote)+1, units=[dict(evidence_start=None, evidence="今天"+quote+"。")])
    annotate("甲"+quote, [seg])
    unit = seg["units"][0]
    assert unit["excerpt"] == dict(start=1, end=len(quote)+1, quote=quote) and unit["evidence_start"] is None
    units = [dict(id=str(i), importance=i%3+1) for i in range(10)]
    for n in range(1, 20):
        groups = board.distribute(units, n)
        assert len(groups) == n and all(groups)
        assert list(dict.fromkeys(u for group in groups for u in group)) == [u["id"] for u in units]
    assert board.allocate([[units[2]],[units[0]]], 4) == [3,1]
    source = "阳光照在书上。小宇出发了。"
    story = client.post("/api/stories",json={"title":"<剧本>","body":source}).json()
    base = f"/api/studio/{story['id']}/{story['revision']}"
    options = dict(scenes=2, shots=2, seconds=5)
    assert client.post(base, json=options).status_code == 409
    for kind in ("text","image"):
        client.put("/api/models/"+kind, json={"base":"https://example.com/v1","model":"mock"}).raise_for_status()
    segment = SegmentAnalysis(summary="出发",units=[
        dict(category="事件", content="阳光照在书上", importance=3, evidence="阳光照在书上"),
        dict(category="事件", content="小宇出发", importance=1, evidence="小宇出发了")])
    with patch("novel_analysis.call_model",return_value=segment):
        client.post(f"/api/analysis/{story['id']}",json={"revision":story["revision"]}).raise_for_status()
    assert client.post(base,json=dict(options,shots=1)).status_code==422
    ids = ["C0001-S001","C0001-S002"]
    outline = board.Outline(logline="启程",cast=[dict(name="小宇", role="学生", look="背包")],
        scenes=[dict(title="场"+str(i),setting="清晨",script="出发",cast=["小宇"],targets=[k])
                for i,k in enumerate(ids)])
    with patch("storyboard.ask",return_value=outline):
        r = client.post(base, json=options)
        r.raise_for_status()
    url = base+"/"+r.json()["id"]

    def get():
        return client.get(url).json()

    def send(action, status=200, **kw):
        data = dict(action=action,version=get()["version"])
        data.update(kw)
        response = client.post(url,json=data)
        assert response.status_code == status, (action,response.text[:200])
        return get()

    assert not get()["preflight"]["ready"]
    send("frame",409)
    send("board",409,version=0)
    send("video",422)
    script = dict(camera="远景", visual="小宇看书", motion="小宇出发", line="",sound="风声")
    single = board.Board(shots=[script])
    with patch("storyboard.ask",side_effect=[single,board.Board(shots=[script,script])]):
        p = send("board")
        assert p["status"]=="failed" and p["scenes"][0]["shots"]
    with patch("storyboard.ask",return_value=single) as mock:
        p = send("board")
        assert p["status"]=="idle" and mock.call_count == 1
    send("frame",409)

    def report(i, retained):
        return board.Review(checks=[dict(id=ids[i], retained=retained, shots=[i+1], reason="测试判断")])
    with patch("storyboard.ask",side_effect=[report(0,False), report(1,True)]):
        p = send("review")
    assert board.metric(p,p["scenes"][1]["checks"]*2) == {"kept":1,"total":1}
    changed = board.Shot(**dict(script,visual="阳光照在书上"))
    with patch("storyboard.ask",side_effect=[changed,report(0,False)]):
        p=send("repair")
    assert not p["scenes"][0]["history"][-1]["accepted"]
    assert p["scenes"][0]["shots"][0]["visual"] == script["visual"]
    with patch("storyboard.ask",side_effect=[changed,report(0,True)]):
        assert send("repair")["scenes"][0]["history"][-1]["accepted"]
    assert client.get(url+"/package",params={"version":get()["version"]}).status_code==409
    data = fixture()
    with patch("frames.image_request",return_value=data) as call:
        p=send("frame")
        assert call.call_count==2
    assert p["preflight"]["ready"] and not p["preflight"]["submitted"] and p["preflight"]["duration"]==10
    item=p["preflight"]["items"][0]
    assert client.get(url+"/images/"+item["image"]).content == data
    assert client.get(url+"/images/project.json").status_code==404
    package=client.get(url+"/package",params={"version":p["version"]})
    package.raise_for_status()
    with ZipFile(BytesIO(package.content)) as archive:
        assert not archive.testzip() and len(archive.namelist())==5
        assert "&lt;剧本&gt;" in archive.read("分镜预览.html").decode()
        assert json.loads(archive.read("manifest.json"))==p["preflight"]
    assert client.put(url+"/frame/1",params={"version":p["version"]},content=b"broken").status_code==422
    p = send("edit",number=1,shot=script)
    assert not p["preflight"]["ready"] and not p["scenes"][0]["checks"] and not p["scenes"][0]["shots"][0]["frame"]
    p = send("restore",number=1,restore=item["image"])
    assert not p["preflight"]["ready"]
    with patch("storyboard.ask",return_value=report(0,True)):
        p = send("review")
    assert p["preflight"]["ready"]
    folder = production.folder_for(Path(os.environ["DDW_DATABASE"]), story["id"],story["revision"],p["id"])
    (folder/item["image"]).write_bytes(b"truncated")
    assert not get()["preflight"]["ready"]
    with patch("frames.image_request",return_value=data) as call:
        p = send("frame")
        assert p["preflight"]["ready"] and call.call_count==1
    p["status"]="running"
    production.save(folder,p)
    assert get()["status"]=="paused"
    client.post("/api/stories",json=dict(story,body="修订稿")).raise_for_status()
    send("edit",409,number=1,shot=script)
    print("production integration passed")

