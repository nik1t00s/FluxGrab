import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
from unittest.mock import patch
import pytest
from PIL import Image

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from worker import Service,Operation,Cancelled,commit_file
from fluxgrab.models import DownloadRequest
from fluxgrab.services.downloader import is_valid_video_url,fetch_video_info,download_video,_format_duration,base_options
from fluxgrab.services.history import HistoryStore
from fluxgrab.services.preview import load_preview_image
from media_fixture import create_media,start_server

@pytest.fixture(autouse=True)
def loopback_environment(monkeypatch):
    monkeypatch.setenv('NO_PROXY','127.0.0.1,localhost')

@pytest.fixture(scope='module')
def media(tmp_path_factory):
    if not shutil.which('ffmpeg'):pytest.skip('FFmpeg needed for synthetic fixtures')
    root=create_media(tmp_path_factory.mktemp('fluxgrab-media'));server=start_server(root)
    yield root,f'http://127.0.0.1:{server.server_port}'
    server.shutdown();server.server_close()

@pytest.mark.parametrize('url',['','ftp://host/video','file:///C:/clip.mp4','https://user:pass@host/video','https://host:99999/v','https://host/\nvideo','https://'])
def test_invalid_urls(url):assert not is_valid_video_url(url)

@pytest.mark.parametrize('url',['https://example.com/video?a=1','http://localhost:8080/a','https://пример.рф/v'])
def test_valid_urls(url):assert is_valid_video_url(url)

def test_noninteger_and_unknown_duration():
    assert _format_duration(65.9)=='1:05'
    assert _format_duration(float('nan'))=='Неизвестно'
    assert _format_duration(0)=='0:00'

def test_local_metadata_thumbnail_and_no_implicit_download(media,tmp_path):
    root,url=media;info=fetch_video_info(url+'/video.html')
    assert 'Studio motion' in info.title
    assert info.webpage_url==url+'/video.html'
    preview=load_preview_image(info.thumbnail_url)
    assert preview and preview.startswith('data:image/jpeg;base64,')
    assert list(tmp_path.iterdir())==[]

def test_bad_thumbnail_is_optional(media):assert load_preview_image(media[1]+'/missing.jpg') is None

def test_video_and_mp3_real_download(media,tmp_path):
    root,url=media;source_hash=hashlib.sha256((root/'clip.mp4').read_bytes()).hexdigest();states=[]
    result=download_video(DownloadRequest(url+'/video.html',tmp_path/'video','video'),lambda *args:states.append(args),lambda *args:None)
    assert result.suffix=='.mp4' and hashlib.sha256(result.read_bytes()).hexdigest()==source_hash
    audio=download_video(DownloadRequest(url+'/video.html',tmp_path/'audio','audio'),lambda *args:None,lambda *args:None)
    assert audio.suffix=='.mp3'
    report=subprocess.run(['ffprobe','-v','error','-show_streams','-of','json',str(audio)],capture_output=True,text=True,check=True)
    streams=json.loads(report.stdout)['streams'];assert len(streams)==1 and streams[0]['codec_name']=='mp3'

def test_real_dash_merges_selected_video_with_audio(media,tmp_path):
    _,url=media;info=fetch_video_info(url+'/dash.mpd');video=next(item for item in info.formats if item.has_video and not item.has_audio)
    result=download_video(DownloadRequest(url+'/dash.mpd',tmp_path,'video',video.format_id,True),lambda *args:None,lambda *args:None)
    streams=json.loads(subprocess.run(['ffprobe','-v','error','-show_streams','-of','json',str(result)],capture_output=True,text=True,check=True).stdout)['streams']
    assert {item['codec_type'] for item in streams}=={'video','audio'}

def test_commit_preserves_existing_file(tmp_path):
    stage=tmp_path/'stage';stage.mkdir();source=stage/'clip.mp4';source.write_bytes(b'new result');output=tmp_path/'output';output.mkdir();existing=output/'clip.mp4';existing.write_bytes(b'original')
    result=commit_file(source,output);assert result.name=='clip (2).mp4' and result.read_bytes()==b'new result';assert existing.read_bytes()==b'original'

def test_atomic_history_is_bounded_and_corrupt_data_safe(tmp_path):
    store=HistoryStore(base_dir=tmp_path)
    for i in range(15):store.add(f'https://example.com/{i}')
    assert len(store.load())==10;store.add('https://example.com/14');assert len(store.load())==10
    store.history_file.write_bytes(b'\xff');assert store.load()==[]

def test_service_does_not_touch_legacy_history(tmp_path):
    legacy=tmp_path/'old.json';original='["https://example.com/one"]';legacy.write_text(original)
    service=Service(tmp_path/'profile',tmp_path/'out',lambda *args:None,legacy)
    assert service.snapshot()['history']==['https://example.com/one'];assert legacy.read_text()==original

def test_failed_preference_update_preserves_settings(tmp_path):
    service=Service(tmp_path/'profile',tmp_path/'out',lambda *args:None);service.configure({'theme':'dark'})
    before=service.preferences_file.read_bytes()
    with pytest.raises(ValueError):service.configure({'output':'relative'})
    assert service.preferences_file.read_bytes()==before

def loaded_service(tmp_path,media,path='/video.html'):
    service=Service(tmp_path/'profile',tmp_path/'out',lambda *args:None);service.fetch_info(media[1]+path);service.fetch_thread.join(30)
    assert service.fetch['status']=='ready',service.fetch
    return service

def test_invalid_format_and_stale_metadata_rejected(tmp_path,media):
    service=loaded_service(tmp_path,media)
    with pytest.raises(ValueError):service.add({'info_id':'stale','mode':'video'})
    with pytest.raises(ValueError):service.add({'info_id':service.info['id'],'mode':'video','format_id':'missing'})

def test_real_service_download_cleans_only_own_stage(tmp_path,media):
    service=loaded_service(tmp_path,media);output=tmp_path/'out';output.mkdir();foreign=output/'other.mp3';foreign.write_bytes(b'keep this')
    service.add({'info_id':service.info['id'],'mode':'audio'});service.start();service.queue_thread.join(30)
    assert service.jobs[0]['status']=='success',service.jobs
    assert Path(service.jobs[0]['output']).name!='other.mp3' and foreign.read_bytes()==b'keep this'
    assert not list(output.glob('.fluxgrab-*'))

def test_cancel_owned_process_and_no_partial_files(tmp_path,media):
    service=loaded_service(tmp_path,media,'/slow.html');service.add({'info_id':service.info['id'],'mode':'video'});service.start()
    deadline=time.time()+10
    while time.time()<deadline and (not service.download_operation or not service.download_operation.process):time.sleep(.02)
    operation=service.download_operation;assert operation and operation.process;process=operation.process
    service.cancel_queue();service.queue_thread.join(10)
    assert not service.queue_thread.is_alive() and process.poll() is not None
    assert service.jobs[0]['status']=='cancelled'
    assert not list((tmp_path/'out').iterdir())

def test_cancel_fetch_and_shutdown(tmp_path,media):
    service=Service(tmp_path/'profile',tmp_path/'out',lambda *args:None);service.fetch_info(media[1]+'/wait.html');service.handle('cancel_fetch',{});service.fetch_thread.join(10)
    assert service.fetch['status']=='cancelled';service.shutdown();assert not list(service.profile.glob('fluxgrab-fetch-*'))

def test_cancel_before_operation_spawn(tmp_path):
    operation=Operation();operation.cancel()
    with pytest.raises(Cancelled):operation.run({},tmp_path,lambda value:None)
    assert operation.process is None

def test_format_dependency_guard_without_ffmpeg(tmp_path):
    with patch('fluxgrab.services.downloader.ffmpeg_available',return_value=False):
        with pytest.raises(ValueError):download_video(DownloadRequest('https://example.com/video',tmp_path,'audio'),lambda *args:None,lambda *args:None)

def test_runtime_configuration_is_explicit():
    with patch('fluxgrab.services.downloader.shutil.which',side_effect=lambda name:'C:/node.exe' if name=='node' else None):
        assert base_options()['js_runtimes']=={'node':{'path':'C:/node.exe'}}



def test_cancel_completed_or_idle_queue_does_not_leave_stopping(tmp_path):
    service=Service(tmp_path/'profile',tmp_path/'out',lambda *args:None)
    assert service.cancel_queue()['queue_status']=='idle'
    service.queue_status='completed';service.queue_thread=threading.current_thread()
    assert service.cancel_queue()['queue_status']=='completed'

def test_ready_video_without_ffmpeg(media,tmp_path):
    with patch('fluxgrab.services.downloader.ffmpeg_available',return_value=False):
        result=download_video(DownloadRequest(media[1]+'/video.html',tmp_path,'video'),lambda *args:None,lambda *args:None)
    assert result.suffix=='.mp4' and result.stat().st_size>0
