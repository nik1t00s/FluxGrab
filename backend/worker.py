"""Desktop service. Each metadata/download operation runs in an owned child."""
from __future__ import annotations
import argparse
from dataclasses import asdict
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import threading
import uuid
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from fluxgrab.services.downloader import fetch_video_info,download_video,is_valid_video_url,ffmpeg_available,js_runtimes,ejs_package_available
from fluxgrab.services.preview import load_preview_image
from fluxgrab.services.history import HistoryStore
from fluxgrab.models import DownloadRequest
from fluxgrab.providers import mts
from fluxgrab.providers.router import is_mts_url,inspect_record,public
import yt_dlp.version

class Cancelled(Exception):pass

def kill_owned(process):
    if process.poll() is not None:return
    if os.name=='nt':subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW,timeout=8)
    else:process.kill()
    try:process.wait(timeout=8)
    except subprocess.TimeoutExpired:process.kill();process.wait(timeout=3)

def commit_file(source,output):
    source=Path(source);output=Path(output)
    for index in range(10000):
        name=source.name if not index else f'{source.stem} ({index+1}){source.suffix}';final=output/name
        try:descriptor=os.open(final,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
        except FileExistsError:continue
        os.close(descriptor)
        try:os.replace(source,final)
        except BaseException:final.unlink(missing_ok=True);raise
        return final
    raise ValueError('Не удалось подобрать свободное имя результата.')

class Operation:
    def __init__(self):self.cancelled=threading.Event();self.lock=threading.Lock();self.process=None
    def cancel(self):
        self.cancelled.set()
        with self.lock:
            if self.process:kill_owned(self.process)
    def run(self,params,stage,callback):
        if self.cancelled.is_set():raise Cancelled()
        specification=stage/'task.json';specification.write_text(json.dumps(params,ensure_ascii=False),encoding='utf-8')
        args=[sys.executable,*([] if getattr(sys,'frozen',False) else ['-u',str(Path(__file__).resolve())]),'--task-file',str(specification)]
        with self.lock:
            if self.cancelled.is_set():raise Cancelled()
            self.process=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,encoding='utf-8',errors='replace',creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        stderr=[]
        def drain():
            for line in self.process.stderr:stderr.append(line[-1000:]);stderr[:]=stderr[-10:]
        reader=threading.Thread(target=drain,daemon=True);reader.start();result=None;failure=''
        try:
            for line in self.process.stdout:
                try:event=json.loads(line)
                except ValueError:continue
                if event.get('result') is not None:result=event['result']
                elif event.get('error'):failure=event['error']
                else:callback(event)
            code=self.process.wait(timeout=5);reader.join(1)
            if self.cancelled.is_set():raise Cancelled()
            if code or failure or result is None:raise ValueError(failure or 'Загрузчик не завершил задачу. '+''.join(stderr)[-1200:])
            return result
        finally:
            with self.lock:
                if self.process.poll() is None:kill_owned(self.process)
                self.process.stdout.close();self.process.stderr.close()

class Service:
    def __init__(self,profile,output,send,legacy=None):
        self.profile=Path(profile).resolve();self.profile.mkdir(parents=True,exist_ok=True);self.send=send;self.lock=threading.RLock();self.revision=0;self.jobs=[];self.queue_thread=None;self.fetch_thread=None;self.fetch_operation=None;self.download_operation=None;self.stopping=False;self.queue_status='idle';self.info=None;self.fetch={'status':'idle','error':'','url':''};self.warning=''
        self.preferences_file=self.profile/'preferences.json';self.preferences={'output':str(Path(output).resolve()),'theme':'light'}
        if self.preferences_file.exists():
            try:self.preferences.update(self.validate_preferences(json.loads(self.preferences_file.read_text(encoding='utf-8'))))
            except (OSError,ValueError):self.warning='Не удалось прочитать настройки. Используются значения по умолчанию.'
        self.history=HistoryStore(base_dir=self.profile)
        if legacy and Path(legacy).is_file() and not self.history.history_file.exists():shutil.copyfile(legacy,self.history.history_file)
    def validate_preferences(self,patch):
        if not isinstance(patch,dict) or set(patch)-{'output','theme'}:raise ValueError('Неизвестная настройка.')
        if 'theme' in patch and patch['theme'] not in ['light','dark']:raise ValueError('Неизвестная тема.')
        if 'output' in patch and (not isinstance(patch['output'],str) or not Path(patch['output']).is_absolute()):raise ValueError('Нужен полный путь папки результатов.')
        return patch
    def snapshot(self):
        with self.lock:return json.loads(json.dumps({'revision':self.revision,'jobs':public(self.jobs),'queue_status':self.queue_status,'fetch':self.fetch,'info':public(self.info),'history':[url for url in self.history.load() if not is_mts_url(url)],'warning':self.warning},ensure_ascii=False))
    def emit(self):
        with self.lock:self.revision+=1;snapshot=self.snapshot()
        self.send({'event':'snapshot','payload':snapshot})
    def bootstrap(self):
        return {'preferences':dict(self.preferences),'snapshot':self.snapshot(),'health':{'ffmpeg':ffmpeg_available(),'ffprobe':bool(shutil.which('ffprobe')),'js_runtime':list(js_runtimes()),'ejs':ejs_package_available(),'mts':True,'yt_dlp':yt_dlp.version.__version__,'bundled':bool(getattr(sys,'frozen',False))}}
    def configure(self,patch):
        with self.lock:
            next_settings={**self.preferences,**self.validate_preferences(patch)};temporary=self.preferences_file.with_suffix('.tmp');temporary.write_text(json.dumps(next_settings,ensure_ascii=False),encoding='utf-8');os.replace(temporary,self.preferences_file);self.preferences=next_settings
        return self.bootstrap()
    def fetch_info(self,url):
        if not is_valid_video_url(url):raise ValueError('Введите полную ссылку http:// или https:// без логина и пароля.')
        if is_mts_url(url):mts.validate_record_url(url);mts._parse_mts_record_url(url)
        with self.lock:
            if self.fetch_thread and self.fetch_thread.is_alive():raise ValueError('Уже получаем информацию. Дождитесь завершения или отмените.')
            self.info=None;self.fetch={'status':'loading','error':'','url':mts.redact_url(url.strip()) if is_mts_url(url) else url.strip()};self.fetch_operation=Operation();operation=self.fetch_operation
            def run():
                try:
                    with tempfile.TemporaryDirectory(prefix='fluxgrab-fetch-',dir=self.profile) as directory:
                        info=operation.run({'method':'info','url':url.strip()},Path(directory),lambda value:None)
                    with self.lock:
                        if operation.cancelled.is_set():raise Cancelled()
                        self.info={**info,'id':str(uuid.uuid4())};self.fetch['status']='ready'
                        try:
                            if not is_mts_url(url):self.history.add(url.strip())
                        except OSError:self.warning='Не удалось сохранить историю ссылок.'
                except Cancelled:
                    with self.lock:self.fetch['status']='cancelled'
                except Exception as error:
                    with self.lock:self.fetch.update(status='error',error=mts.redact_text(str(error),url) if is_mts_url(url) else str(error))
                finally:self.emit()
            self.fetch_thread=threading.Thread(target=run,daemon=True);self.emit();self.fetch_thread.start()
        return self.snapshot()
    def add(self,params):
        with self.lock:
            if not self.info or params.get('info_id')!=self.info['id']:raise ValueError('Сначала получите информацию по этой ссылке.')
            if len(self.jobs)>=50:raise ValueError('В очереди не больше 50 задач. Уберите завершённые задачи.')
            provider=self.info.get('provider','generic')
            if provider=='mts':
                if params.get('mode')!='record' or params.get('format_id'):raise ValueError('Для МТС Линк доступна запись со всеми её дорожками.')
                if not ffmpeg_available() or not shutil.which('ffprobe'):raise ValueError('Для записей МТС Линк нужны FFmpeg и FFprobe в PATH.')
                job={'id':str(uuid.uuid4()),'provider':'mts','url':self.info['webpage_url'],'_source_url':self.info['_source_url'],'title':self.info['title'],'mode':'record','format_id':None,'format_label':'Все дорожки записи','needs_ffmpeg':True,'save_dir':self.preferences['output'],'status':'queued','progress':0,'phase':'В очереди','details':'','error':'','output':None,'outputs':[],'size':0,'video_tracks':self.info.get('video_tracks'),'audio_tracks':self.info.get('audio_tracks'),'sources_count':self.info.get('sources_count')}
                self.jobs.append(job);self.emit();return self.snapshot()
            mode=params.get('mode');fid=params.get('format_id') or None
            if mode not in ['video','audio']:raise ValueError('Неизвестный режим.')
            selected=next((item for item in self.info['formats'] if item['format_id']==fid),None)
            if fid and not selected:raise ValueError('Формат больше не доступен.')
            if selected and not selected['has_video' if mode=='video' else 'has_audio']:raise ValueError('Этот формат не подходит выбранному режиму.')
            needs=mode=='audio' or bool(selected and selected['has_video'] and not selected['has_audio'])
            if needs and not ffmpeg_available():raise ValueError('Для этого режима или формата нужен FFmpeg в PATH.')
            job={'id':str(uuid.uuid4()),'provider':'generic','outputs':[],'url':self.info['webpage_url'],'title':self.info['title'],'mode':mode,'format_id':fid,'format_label':selected['label'] if selected else 'Лучший доступный формат','needs_ffmpeg':needs,'save_dir':self.preferences['output'],'status':'queued','progress':0,'phase':'В очереди','details':'','error':'','output':None,'size':0}
            self.jobs.append(job)
        self.emit();return self.snapshot()
    def start(self):
        with self.lock:
            if self.queue_thread and self.queue_thread.is_alive():raise ValueError('Очередь уже выполняется.')
            if not any(job['status']=='queued' for job in self.jobs):raise ValueError('В очереди нет ожидающих задач.')
            self.stopping=False;self.queue_status='running';self.queue_thread=threading.Thread(target=self.run_queue,daemon=True);self.queue_thread.start()
        self.emit();return self.snapshot()
    def run_queue(self):
        try:
            while True:
                with self.lock:
                    if self.stopping:break
                    job=next((item for item in self.jobs if item['status']=='queued'),None)
                    if not job:break
                    job.update(status='running',phase='Подготовка');operation=Operation();self.download_operation=operation
                self.emit()
                last_emit=[0.0]
                def callback(event):
                    with self.lock:
                        if 'progress' in event:job['progress']=round(float(event['progress'])*100,1)
                        if 'phase' in event:job['phase']=event['phase'];job['details']=event.get('details','')
                        for key in ['sources_count','video_tracks','audio_tracks']:
                            if key in event:job[key]=event[key]
                    now=time.monotonic()
                    if 'phase' in event or now-last_emit[0]>=.15 or job['progress']>=100:
                        last_emit[0]=now;self.emit()
                committed=[]
                try:
                    output=Path(job['save_dir']);output.mkdir(parents=True,exist_ok=True)
                    with tempfile.TemporaryDirectory(prefix='.fluxgrab-',dir=output) as directory:
                        stage=Path(directory);result=operation.run({'method':'download','provider':job.get('provider','generic'),'url':job.get('_source_url',job['url']),'save_dir':str(stage),'mode':job['mode'],'format_id':job['format_id'],'needs_ffmpeg':job['needs_ffmpeg']},stage,callback)
                        sources=[Path(value).resolve() for value in (result.get('file_paths') or [result.get('path')])]
                        if not sources or len(sources)>50 or len(set(sources))!=len(sources) or any(source.parent!=stage.resolve() or not source.is_file() for source in sources):raise ValueError('Готовый файл не принадлежит текущей задаче.')
                        with self.lock:
                            if operation.cancelled.is_set():raise Cancelled()
                            try:
                                for source in sources:committed.append(commit_file(source,output))
                            except BaseException:
                                for final in committed:final.unlink(missing_ok=True)
                                raise
                            job.update(status='success',phase='Готово',progress=100,output=str(committed[0]),outputs=[str(final) for final in committed],size=sum(final.stat().st_size for final in committed))
                except Cancelled:
                    with self.lock:job.update(status='cancelled',phase='Остановлено')
                except Exception as error:
                    with self.lock:job.update(status='error',phase='Ошибка',error=mts.redact_text(str(error),job.get('_source_url','')) if job.get('provider')=='mts' else str(error))
                finally:
                    with self.lock:self.download_operation=None
                    self.emit()
        finally:
            with self.lock:self.queue_status='stopped' if self.stopping else 'completed'
            self.emit()
    def cancel_queue(self):
        with self.lock:
            if self.queue_status not in ['running','stopping'] or not self.queue_thread or not self.queue_thread.is_alive():return self.snapshot()
            self.stopping=True;self.queue_status='stopping';operation=self.download_operation
        if operation:operation.cancel()
        self.emit();return self.snapshot()
    def mutate_job(self,method,job_id):
        with self.lock:
            job=next((item for item in self.jobs if item['id']==job_id),None)
            if not job:raise ValueError('Задача не найдена.')
            if job['status']=='running':raise ValueError('Сначала остановите текущую загрузку.')
            if method=='remove':self.jobs.remove(job)
            elif job['status'] in ['error','cancelled']:job.update(status='queued',phase='В очереди',progress=0,error='',details='')
            else:raise ValueError('Повтор доступен для задач с ошибкой или после отмены.')
        self.emit();return self.snapshot()
    def shutdown(self):
        with self.lock:self.stopping=True;operations=[self.fetch_operation,self.download_operation]
        for operation in operations:
            if operation:operation.cancel()
        for thread in [self.fetch_thread,self.queue_thread]:
            if thread and thread.is_alive():thread.join(10)
        return True
    def handle(self,method,params):
        if method=='bootstrap':return self.bootstrap()
        if method=='snapshot':return self.snapshot()
        if method=='configure':return self.configure(params)
        if method=='fetch':return self.fetch_info(params.get('url'))
        if method=='cancel_fetch':
            if self.fetch_operation:self.fetch_operation.cancel()
            return True
        if method=='add':return self.add(params)
        if method=='start':return self.start()
        if method=='cancel':return self.cancel_queue()
        if method in ['remove','retry']:return self.mutate_job(method,params.get('id'))
        if method=='clear_finished':
            with self.lock:self.jobs=[job for job in self.jobs if job['status'] not in ['success','error','cancelled']]
            self.emit();return self.snapshot()
        if method=='shutdown':return self.shutdown()
        raise ValueError('Неизвестная команда.')

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--profile-dir');parser.add_argument('--output-dir');parser.add_argument('--legacy-history');parser.add_argument('--task-file');args=parser.parse_args()
    sys.stdin.reconfigure(encoding='utf-8');sys.stdout.reconfigure(encoding='utf-8');writer_lock=threading.Lock()
    def send(value):
        with writer_lock:
            try:print(json.dumps(value,ensure_ascii=False,allow_nan=False),flush=True)
            except (BrokenPipeError,OSError):pass
    if args.task_file:
        try:
            task=json.loads(Path(args.task_file).read_text(encoding='utf-8'))
            if task['method']=='info':
                if is_mts_url(task['url']):result=inspect_record(task['url'])
                else:
                    info=fetch_video_info(task['url']);result={**asdict(info),'provider':'generic','preview':load_preview_image(info.thumbnail_url)}
            elif task.get('provider')=='mts':
                def progress(event):
                    phases={'downloading':'Скачивание дорожек','assembling':'Сборка записи','information':'Информация о записи'}
                    value={key:event[key] for key in ['sources_count','video_tracks','audio_tracks'] if key in event}
                    if event.get('phase'):value['phase']=phases.get(event['phase'],'Обработка записи')
                    if event.get('status')=='downloading':value['phase']='Скачивание дорожек'
                    if 'percent' in event:value['progress']=max(0,min(.99,float(event['percent'])/100))
                    if event.get('message'):value['details']=mts.redact_text(str(event['message']),task['url']);value.setdefault('phase','Обработка записи')
                    if value:send(value)
                record=mts.download_record(task['url'],task['save_dir'],progress)
                result={'file_paths':[str(file) for file in record.file_paths]}
            else:
                request=DownloadRequest(task['url'],Path(task['save_dir']),task['mode'],task.get('format_id'),task.get('needs_ffmpeg',False));file=download_video(request,lambda phase,details:send({'phase':phase,'details':details}),lambda progress,text:send({'progress':progress}));result={'path':str(file)}
            send({'result':result})
        except Exception as error:send({'error':mts.redact_text(str(error),task.get('url','')) if is_mts_url(task.get('url')) else str(error)});sys.exit(1)
        return
    if not args.profile_dir or not args.output_dir:parser.error('Нужен профиль и папка результатов.')
    service=Service(args.profile_dir,args.output_dir,send,args.legacy_history)
    try:
        for line in sys.stdin:
            request=None
            try:
                request=json.loads(line);result=service.handle(request['method'],request.get('params') or {});send({'id':request['id'],'result':result})
                if request['method']=='shutdown':break
            except Exception as error:send({'id':request.get('id') if isinstance(request,dict) else None,'error':str(error)})
    finally:service.shutdown()
if __name__=='__main__':main()
