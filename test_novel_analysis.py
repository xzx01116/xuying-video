from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os

from fastapi.testclient import TestClient

with TemporaryDirectory() as folder:
    os.environ["DDW_DATABASE"] = str(Path(folder) / "test.sqlite3")
    from server import app
    from novel_analysis import CHUNK_SIZE, split_novel, SegmentAnalysis, Overview, parse_response

    def response(content, finish="stop"):
        return {"choices":[{"message":{"content":content},"finish_reason":finish}]}

    wrapped = '<think>{}</think>\n结果如下\n```json\n{"summary":"测试"}\n```'
    assert parse_response(response(wrapped), Overview).summary == "测试"
    assert parse_response(response([{"text":wrapped}]), Overview).summary == "测试"
    for data, reason in [(response("无结果"), "JSON"),
                         (response('{"summary":""}'), "summary"),
                         (response('{"summary":"半段', "length"), "截断")]:
        try:
            parse_response(data, Overview)
        except RuntimeError as error:
            assert reason in str(error)
        else:
            raise AssertionError("Invalid response accepted")

    client = TestClient(app)
    source = "林夏登上地铁。\n" * 1700
    ranges = split_novel(source)
    assert "".join(source[start:end] for start, end in ranges) == source
    assert all(end - start <= CHUNK_SIZE for start, end in ranges)
    story = client.post("/api/stories", json={"title":"原创测试", "body":source}).json()
    url = f"/api/analysis/{story['id']}"
    request = {"revision":story["revision"]}
    assert client.get(url, params=request).json() is None
    assert client.post(url, json=request).status_code == 400
    client.put("/api/models/text", json={"base":"https://example.com/v1","model":"mock"}).raise_for_status()

    result = SegmentAnalysis.model_validate({
        "summary":"林夏乘坐地铁。",
        "units":[
            {"category":"事件","content":"林夏乘坐地铁","importance":3,"evidence":"林夏登上地铁"},
            {"category":"地点","content":"未确认的地点","importance":1,"evidence":"不存在的文本"},
        ],
    })
    with patch("novel_analysis.call_model", side_effect=[result, RuntimeError("模拟网络错误")]):
        client.post(url,json=request).raise_for_status()
    partial = client.get(url,params=request).json()
    assert partial["status"] == "failed" and partial["completed"] == 1
    assert "段" in partial["error"] and "模拟网络错误" in partial["error"]
    with patch("novel_analysis.call_model", side_effect=[result, Overview(summary="整体故事摘要")]) as mock:
        client.post(url,json=request).raise_for_status()
        assert mock.call_count == 2
    complete = client.get(url,params=request).json()
    assert complete["status"] == "completed" and complete["completed"] == len(ranges)
    assert complete["overview"] == "整体故事摘要"
    delta = client.get(url,params=dict(request,known=[2])).json()
    assert delta["segments"] == complete["segments"][:1] and delta["completed"] == 2
    unchanged = client.get(url,params=dict(request,known=[2,1])).json()
    assert unchanged["segments"] == [] and unchanged["completed"] == 2
    assert client.post("/api/stories",json=story).json()==story
    assert client.get(url,params=request).json()==complete
    for segment in complete["segments"]:
        unit = segment["units"][0]
        assert source[unit["evidence_start"]:unit["evidence_end"]] == unit["evidence"]
        assert segment["units"][1]["evidence_start"] is None
    with patch("novel_analysis.call_model") as mock:
        client.post(url,json=request).raise_for_status()
        mock.assert_not_called()
    # A ten-segment story has two intermediate summaries followed by one final merge.
    long_story = client.post("/api/stories", json={"title":"长篇", "body":"甲" * CHUNK_SIZE * 10}).json()
    long_url = f"/api/analysis/{long_story['id']}"
    with patch("novel_analysis.call_model", side_effect=[
        *([result] * 10), Overview(summary="前八段"), Overview(summary="后两段"), RuntimeError("模拟中断")
    ]):
        client.post(long_url, json=request).raise_for_status()
    interrupted = client.get(long_url, params=request).json()
    assert interrupted["completed"] == 10 and interrupted["status"] == "failed"
    assert "汇总故事摘要" in interrupted["error"]
    with patch("novel_analysis.call_model", return_value=Overview(summary="完整故事")) as mock:
        client.post(long_url, json=request).raise_for_status()
        mock.assert_called_once()
        assert mock.call_args.args[4] == '["前八段", "后两段"]'
    assert client.get(long_url, params=request).json()["overview"] == "完整故事"
    print("Passed: summary checkpoints, resume without repeating successful merges.")
    print("Passed: chunk coverage, model config requirement, failure/resume, source grounding, completion, duplicate start.")
