import os, tempfile
from unittest.mock import patch
from fastapi.testclient import TestClient

with tempfile.TemporaryDirectory() as d:
    os.environ['DDW_DATABASE']=d+'/test.sqlite3'
    import server
    client=TestClient(server.app)
    for kind in ['text','image','video']:
        url='/api/models/'+kind
        data=dict(base='https://example.com/v1',model='demo',key='demo-secret')
        assert client.put(url,json=data).json()['saved']
        assert 'demo-secret' not in client.get('/api/models').text
        assert b'demo-secret' not in server.DB.read_bytes()
        with patch('models.httpx.get') as get:
            get.return_value.status_code=200
            get.return_value.json.return_value={'data':[{'id':'demo'}]}
            result=client.post(url+'/test')
            assert result.status_code==200,result.text
            assert get.call_args.kwargs['headers']['Authorization']=='Bearer demo-secret'
        data.update(base='https://other.example.com', key='')
        assert client.put(url,json=data).status_code==400
        assert not client.put(url,json=dict(data,clear=True)).json()['saved']
print('passed')
