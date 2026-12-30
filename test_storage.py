import os,tempfile
with tempfile.TemporaryDirectory() as d:
    os.environ['DDW_DATABASE']=d+'/test.sqlite3'
    import server as s
    a=s.save(s.Story(title='雨夜',body='第一段'))
    b=s.Story(**a)
    b.body='第二段'
    assert s.save(b)==s.stories()[0]
    from fastapi.testclient import TestClient
    client=TestClient(s.app)
    meta=client.get('/api/stories?summary=true').json()[0]
    assert 'body' not in meta and meta['revision']==2
    full=client.get('/api/stories/'+str(meta['id'])).json()
    assert full==s.stories()[0]
    assert client.get('/api/stories/999').status_code==404
    assert client.post('/api/stories?summary=true',json=full).json()==meta
    assert client.get('/api/stories').json()==[full]
    try: s.save(b)
    except s.HTTPException as e: assert e.status_code==409
    else: raise AssertionError
    print('passed')
