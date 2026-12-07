import json,shutil,subprocess,sys,time
from pathlib import Path
from unittest.mock import patch
import pytest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from worker import Service
from fluxgrab.providers import mts
from fluxgrab.providers.router import inspect_record,is_mts_url
from mts_fixture import create_media,start_server
TOKEN='fixture-secret-token'
def url(record=101):return f'https://events.webinar.ru/record-new/{record}/{TOKEN}'
@pytest.fixture(scope='module')
def media(tmp_path_factory):
    if not shutil.which('ffmpeg'):pytest.skip('FFmpeg required')
    root=create_media(tmp_path_factory.mktemp('combined-mts'));server=start_server(root)
    (root/'generic.html').write_text('<html><head><title>Local video</title></head><body><video controls src="/ready.mp4"></video></body></html>')
    yield root,f'http://127.0.0.1:{server.server_port}'
    server.shutdown();server.server_close()
@pytest.fixture
def api(media,monkeypatch):monkeypatch.setenv('MTS_LINK_TEST_API',media[1]);monkeypatch.setenv('NO_PROXY','127.0.0.1,localhost');return media
def loaded(tmp_path,value):
    service=Service(tmp_path/'profile',tmp_path/'output',lambda event:None);service.fetch_info(value);service.fetch_thread.join(25)
    assert service.fetch['status']=='ready',service.fetch
    return service
def add(service,mode='record'):return service.add({'info_id':service.info['id'],'mode':mode})
def run(service):service.start();service.queue_thread.join(35);assert not service.queue_thread.is_alive();return service.snapshot()
@pytest.mark.parametrize('value',['https://mts-link.ru/record-new/1/x','https://events.webinar.ru/record-new/1/x','https://MY.MTS-LINK.RU/record-new/1/x'])
def test_mts_hosts(value):assert is_mts_url(value)
@pytest.mark.parametrize('value',[None,'https://webinar.ru.invalid/record-new/1/x','https://notwebinar.ru/a','https://example.com/a','broken'])
def test_generic_hosts(value):assert not is_mts_url(value)
def test_metadata_does_not_download_and_tokens_never_enter_history(api,tmp_path):
    service=loaded(tmp_path,url());snapshot=service.snapshot()
    assert snapshot['info']['provider']=='mts' and snapshot['info']['video_tracks']==2 and snapshot['info']['audio_tracks']==2
    assert not (tmp_path/'output').exists();assert TOKEN not in json.dumps(service.bootstrap());assert snapshot['history']==[]
    assert '_source_url' not in json.dumps(snapshot)
@pytest.mark.parametrize('record',[101,102,103,104,105,107])
def test_real_record_preserves_all_outputs(api,tmp_path,record):
    service=loaded(tmp_path,url(record));add(service);snapshot=run(service);job=snapshot['jobs'][0]
    assert job['status']=='success',job
    assert len(job['outputs'])==(2 if record==104 else 1)
    assert all(Path(p).is_file() and Path(p).stat().st_size for p in job['outputs'])
    assert job['output']==job['outputs'][0] and TOKEN not in json.dumps(snapshot)
    assert not list((tmp_path/'output').glob('.fluxgrab-*'))
def test_generic_and_mts_share_one_sequential_queue(api,tmp_path):
    service=loaded(tmp_path,api[1]+'/generic.html');add(service,'video');service.fetch_info(url());service.fetch_thread.join(25);add(service)
    snapshot=run(service);assert [j['provider'] for j in snapshot['jobs']]==['generic','mts'];assert all(j['status']=='success' for j in snapshot['jobs']);assert len(service.history.load())==1
@pytest.mark.parametrize('record',[401,403,404])
def test_access_error_is_explicit_and_redacted(api,tmp_path,record):
    service=Service(tmp_path/'profile',tmp_path/'out',lambda value:None);service.fetch_info(url(record));service.fetch_thread.join(25)
    assert service.fetch['status']=='error' and TOKEN not in json.dumps(service.snapshot())
def test_mts_rejects_mp3_or_arbitrary_format(api,tmp_path):
    service=loaded(tmp_path,url())
    with pytest.raises(ValueError):add(service,'audio')
    with pytest.raises(ValueError):service.add({'info_id':service.info['id'],'mode':'record','format_id':'fake'})
    assert not service.jobs
def test_tools_required_before_queueing(api,tmp_path):
    service=loaded(tmp_path,url())
    with patch('worker.ffmpeg_available',return_value=False),pytest.raises(ValueError):add(service)
def test_existing_files_preserved_when_names_collide(api,tmp_path):
    service=loaded(tmp_path,url(104));add(service);run(service);old={p:p.read_bytes() for p in (tmp_path/'output').iterdir()};add(service);run(service)
    assert len(list((tmp_path/'output').iterdir()))==4
    for p,value in old.items():assert p.read_bytes()==value
def test_cancel_mts_stops_owned_child_and_cleans_stage(api,tmp_path):
    service=loaded(tmp_path,url(999));add(service);service.start();deadline=time.time()+15
    while time.time()<deadline and (not service.download_operation or not service.download_operation.process):time.sleep(.02)
    process=service.download_operation.process;service.cancel_queue();service.queue_thread.join(10)
    assert not service.queue_thread.is_alive() and process.poll() is not None;assert service.jobs[0]['status']=='cancelled';assert list((tmp_path/'output').iterdir())==[]
def test_multi_file_commit_failure_rolls_back_own_outputs(api,tmp_path):
    import worker
    service=loaded(tmp_path,url(104));output=tmp_path/'output';output.mkdir();foreign=output/'keep.txt';foreign.write_text('user file');add(service);real=worker.commit_file;calls=[]
    def fail_second(source,dest):
        calls.append(source)
        if len(calls)==2:raise OSError('Fixture commit failure')
        return real(source,dest)
    with patch('worker.commit_file',side_effect=fail_second):snapshot=run(service)
    assert snapshot['jobs'][0]['status']=='error';assert list(output.iterdir())==[foreign];assert foreign.read_text()=='user file'
def test_historical_mts_secrets_hidden_without_rewriting_old_history(tmp_path):
    service=Service(tmp_path/'profile',tmp_path/'out',lambda value:None);service.history.add(url());before=service.history.history_file.read_bytes();assert service.snapshot()['history']==[];assert before==service.history.history_file.read_bytes()

def test_unknown_stream_kinds_are_not_presented_as_zero_tracks(api):
    info=inspect_record(url(105));assert info['sources_count']==1 and info['video_tracks'] is None and info['audio_tracks'] is None
