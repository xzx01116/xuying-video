"""Offline integration of explicit remote submission, local voice, and ordered MP4 assembly."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os
import wave

from fastapi.testclient import TestClient

with TemporaryDirectory() as tmp:
    os.environ["DDW_DATABASE"]=str(Path(tmp)/"test.sqlite3")
    from server import app, DB
    import production
    import video_assembly
    import video_workbench

    client=TestClient(app)
    created=client.post("/api/stories",json=dict(title="测试",body="测试剧本")).raise_for_status().json()
    story,revision=created["id"],created["revision"]
    key="a"*32
    folder=production.folder_for(DB,story,revision,key)
    folder.mkdir(parents=True)
    image=folder/"frame.jpeg"
    image.write_bytes(b"image placeholder for mocked provider")
    shots=[dict(number=n,seconds=2,camera="全景",visual="空房",motion="静止",line="测试对白",sound="",
                frame=dict(file=image.name,bytes=image.stat().st_size,prompt="静帧")) for n in range(1,3)]
    project=dict(title="测试",revision=revision,version=0,status="idle",options=dict(seconds=2,shots=2),
                 scenes=[dict(title="测试场",shots=[shot],checks=[dict(id=str(shot["number"]),retained=True)]) for shot in shots])
    production.save(folder,project)
    model="doubao-seedance-2-5-flash-261115"
    actors=[dict(id="han",name="韩立",aliases=[],forms=["青袍分魂","赤金神像"],frame={"form":"青袍分魂"}),
            dict(id="elder",name="元婴老者",aliases=[],forms=["黑袍本体","元婴"],frame={"form":"黑袍本体"})]
    cast_scene=dict(cast=["韩立","元婴老者"])
    pictured=[dict(number=4,visual="元婴老者的本体留在石阶，半透明元婴飞起。"),
              dict(number=5,visual="山壁和守山弟子。",motion="金手拦住抱玉符的元婴。")]
    refs=video_workbench.visible_forms(pictured,cast_scene,actors)
    assert {(r["form"],tuple(r["shots"])) for r in refs}=={
        ("黑袍本体",(4,)),("元婴",(4,5)),("赤金神像",(5,))}
    guided=video_workbench.request_data(shots,image,model,references=[(refs[-1],image)])
    assert [item["role"] for item in guided["content"][1:]]==["reference_image","reference_image"]
    assert guided["omni_reference_task_type"]=="reference"
    assert "@图像2 是元婴老者的元婴造型参考" in guided["content"][0]["text"]
    client.put("/api/models/video",json=dict(base="https://ark.cn-beijing.volces.com/api/v3",model=model,key="dummy")).raise_for_status()
    url=f"/api/video/{story}/{revision}/{key}"
    video=Path(tmp)/"fixture.mp4"
    video_assembly.run("ffmpeg",["-v","error","-f","lavfi","-i","color=c=blue:s=320x180:r=24",
                                "-t","4","-c:v","libx264","-pix_fmt","yuv420p",str(video)])
    voice=Path(tmp)/"voice.wav"
    with wave.open(str(voice),"wb") as file:
        file.setparams((1,2,16000,16000,"NONE","not compressed"))
        file.writeframes(bytes(32000))

    def archive(fake, directory, clip):
        name=f'clip-{clip["id"]}.mp4'
        (directory/name).write_bytes(video.read_bytes())
        return dict(file=name,actual=4,status="ready",error="")

    assert client.post(url+"/clips",json=dict(shots=[1,2],model=model,revision_version=1)).status_code==409
    with patch("video_workbench.ark",side_effect=[dict(id="fake1"),dict(status="succeeded",content=dict(video_url="fake")),
                                                dict(id="fake2"),dict(status="succeeded",content=dict(video_url="fake"))]) as ark, \
            patch("video_workbench.archive_result",side_effect=archive):
        for n in (1,2):
            command=dict(shots=[n],model=model,revision_version=1)
            if n==1:
                command["prompt"]="自定义提示词"
            client.post(url+"/clips",json=command).raise_for_status()
            clip=client.get(url).raise_for_status().json()["clips"][-1]
            client.post(url+"/clips/"+clip["id"]+"/refresh").raise_for_status()
        duplicate=client.post(url+"/clips",json=command).raise_for_status().json()
        assert len(duplicate["clips"])==2 and ark.call_count==4
        payload=ark.call_args_list[0].kwargs["payload"]
        assert payload["duration"]==4 and payload["generate_audio"] and payload["content"][1]["role"]=="first_frame"
        assert payload["content"][0]["text"]=="自定义提示词"
        assert client.get(url).json()["clips"][0]["prompt"]=="自定义提示词"

    first,last=client.get(url).json()["clips"]
    subtitles_url=url+"/clips/"+first["id"]+"/subtitles"
    detected=[dict(start=.5,end=1.5,text="测试对白")]
    with patch("video_subtitles.transcribe",return_value=detected) as recognize:
        assert client.post(subtitles_url+"/recognize").raise_for_status().json()["cues"]==detected
        assert recognize.call_args.args[0].name==first["file"]
    overlap=detected+[dict(start=1,end=2,text="重叠")]
    assert client.put(subtitles_url,json={"cues":overlap}).status_code==422
    captioned=client.put(subtitles_url,json={"cues":detected}).raise_for_status().json()["clips"][0]
    assert captioned["file"]!=first["file"] and captioned["subtitles"]["source"]==first["file"]
    revised=client.put(subtitles_url,json={"cues":[dict(start=.5,end=1.5,text="校对后的对白")]}).raise_for_status().json()["clips"][0]
    assert revised["file"]!=captioned["file"] and revised["subtitles"]["source"]==first["file"]
    voice_url=url+"/clips/"+first["id"]+"/voice"
    assert client.put(voice_url+"?offset=3",content=voice.read_bytes()).status_code==422
    client.put(voice_url+"?offset=.5",content=voice.read_bytes()).raise_for_status()
    assert client.get(url).json()["clips"][0]["voice"]["offset"]==.5
    bad=client.post(url+"/exports",json=dict(clips=[first["id"],first["id"]]))
    assert bad.status_code==422
    client.post(url+"/exports",json=dict(clips=[last["id"],first["id"]])).raise_for_status()
    exported=client.get(url).json()["exports"][0]
    assert exported["status"]=="ready",exported
    assert abs(exported["actual"]-4)<.2 and exported["shots"]==[1,2]
    media=client.get(url+"/files/"+exported["file"],headers={"Range":"bytes=0-127"})
    assert media.status_code==206 and len(media.content)==128
    assert client.get(url+"/files/workbench.json").status_code==404
    print("video workbench integration passed")

