"""GUI-free yt-dlp operations. A desktop child process owns each operation."""
from __future__ import annotations
from pathlib import Path
import math
import re
import shutil
from urllib.parse import urlparse
from yt_dlp import YoutubeDL
from fluxgrab.models import DownloadRequest,FormatOption,VideoInfo

def is_valid_video_url(value):
    if not isinstance(value,str) or not value.strip() or len(value)>8192 or any(ord(char)<32 for char in value):return False
    try:
        parsed=urlparse(value.strip());host=parsed.hostname;port=parsed.port
        return parsed.scheme in {'http','https'} and bool(host) and not parsed.username and not parsed.password and (port is None or 1<=port<=65535)
    except ValueError:return False

def ffmpeg_available():return bool(shutil.which('ffmpeg'))
def js_runtimes():
    result={}
    for name,executable in [('deno','deno'),('node','node'),('quickjs','qjs')]:
        located=shutil.which(executable)
        if located:result[name]={'path':located}
    return result
def js_runtime_available():return bool(js_runtimes())
def ejs_package_available():
    try:import yt_dlp_ejs;return True
    except ImportError:return False

def _format_duration(seconds):
    if not isinstance(seconds,(int,float)) or not math.isfinite(seconds) or seconds<0:return 'Неизвестно'
    seconds=int(seconds);hours,rest=divmod(seconds,3600);minutes,seconds=divmod(rest,60)
    return f'{hours}:{minutes:02d}:{seconds:02d}' if hours else f'{minutes}:{seconds:02d}'
def _format_filesize(size):
    if not isinstance(size,(int,float)) or not math.isfinite(size) or size<=0:return 'Размер неизвестен'
    value=float(size)
    for unit in ['Б','КБ','МБ','ГБ','ТБ']:
        if value<1024 or unit=='ТБ':return f'{int(value)} {unit}' if unit=='Б' else f'{value:.1f} {unit}'
        value/=1024

class QuietLogger:
    def debug(self,message):pass
    def warning(self,message):pass
    def error(self,message):pass

def base_options():
    return {'quiet':True,'no_warnings':True,'logger':QuietLogger(),'noplaylist':True,'socket_timeout':15,'retries':2,'fragment_retries':2,'cachedir':False,'js_runtimes':js_runtimes(),'remote_components':set()}

def fetch_video_info(url):
    if not is_valid_video_url(url):raise ValueError('Нужна полная ссылка http:// или https:// без логина и пароля.')
    with YoutubeDL({**base_options(),'skip_download':True}) as ydl:info=ydl.extract_info(url.strip(),download=False)
    if not isinstance(info,dict) or info.get('_type') in {'playlist','multi_video'} or 'entries' in info:raise ValueError('Добавьте ссылку на одно видео. Списки воспроизведения не поддерживаются.')
    if info.get('is_live'):raise ValueError('Сейчас идёт прямая трансляция. Добавьте запись после завершения эфира.')
    formats=[];seen=set()
    for item in info.get('formats') or [info]:
        fid=str(item.get('format_id') or '');video=item.get('vcodec') not in (None,'none');audio=item.get('acodec') not in (None,'none')
        if not fid or fid in seen or not(video or audio):continue
        seen.add(fid);resolution=str(item.get('resolution') or item.get('format_note') or (f"{item['height']}p" if item.get('height') else '—'));ext=str(item.get('ext') or '—')
        kind='Видео + аудио' if video and audio else 'Только видео' if video else 'Только аудио';size=_format_filesize(item.get('filesize') or item.get('filesize_approx'))
        formats.append(FormatOption(fid,f'{kind} · {resolution} · {ext.upper()} · {size}',video,audio,ext,resolution,size,re.sub(r'\s+',' ',str(item.get('format') or '')).strip()))
    formats.sort(key=lambda item:(item.has_video,max([int(value) for value in re.findall(r'\d+',item.resolution)] or [0]),item.has_audio),reverse=True)
    return VideoInfo(str(info.get('title') or 'Без названия'),_format_duration(info.get('duration')),url.strip(),info.get('thumbnail'),str(info.get('extractor_key') or info.get('extractor') or 'Видео'),formats[:500])

def download_video(request:DownloadRequest,on_status,on_progress):
    if not is_valid_video_url(request.url):raise ValueError('Некорректная ссылка.')
    if request.mode not in {'video','audio'}:raise ValueError('Неизвестный режим загрузки.')
    if (request.mode=='audio' or request.needs_ffmpeg) and not ffmpeg_available():raise ValueError('Для этого формата нужен FFmpeg в PATH.')
    request.save_dir.mkdir(parents=True,exist_ok=True);final_paths=[]
    def progress(data):
        if data.get('status')=='downloading':
            downloaded=data.get('downloaded_bytes') or 0;total=data.get('total_bytes') or data.get('total_bytes_estimate') or 0
            speed=data.get('speed');eta=data.get('eta');details=[]
            if speed:details.append(f'{_format_filesize(speed)}/с')
            if eta is not None:details.append(f'Осталось {int(eta)} с')
            on_status('Загрузка',' · '.join(details) or 'Скачиваем файл');on_progress(min(.98,downloaded/total) if total else 0,'')
        elif data.get('status')=='finished':on_status('Обработка','Завершаем загрузку и обработку');on_progress(.98,'')
    def postprocessor(data):
        if data.get('status')=='started':on_status('Обработка','Объединяем потоки или извлекаем аудио')
        filepath=(data.get('info_dict') or {}).get('filepath')
        if filepath:final_paths.append(Path(filepath))
    if request.mode=='audio':
        selected=request.format_id or 'bestaudio/best';processors=[{'key':'FFmpegExtractAudio','preferredcodec':'mp3','preferredquality':'192'}]
    else:
        selected=f'{request.format_id}+bestaudio/best' if request.format_id and request.needs_ffmpeg else request.format_id or ('bestvideo*+bestaudio/best' if ffmpeg_available() else 'best[acodec!=none][vcodec!=none]/best')
        processors=[]
    options={**base_options(),'format':selected,'outtmpl':str(request.save_dir/'%(title).160B [%(id)s].%(ext)s'),'windowsfilenames':True,'overwrites':False,'progress_hooks':[progress],'postprocessor_hooks':[postprocessor],'merge_output_format':'mp4','postprocessors':processors}
    on_status('Подготовка','Получаем данные загрузки');on_progress(0,'')
    with YoutubeDL(options) as ydl:
        info=ydl.extract_info(request.url,download=True)
        if not isinstance(info,dict) or 'entries' in info:raise ValueError('Нужна ссылка на одно видео.')
        possible=[*reversed(final_paths),Path(info['filepath']) if info.get('filepath') else Path(ydl.prepare_filename(info))]
    extensions={'.mp3'} if request.mode=='audio' else {'.mp4','.webm','.mkv','.mov','.flv','.avi','.m4v','.ts','.ogv'}
    candidates=[file.resolve() for file in possible if file.suffix.lower() in extensions and file.is_file() and file.resolve().parent==request.save_dir.resolve()]
    if not candidates:
        candidates=[file.resolve() for file in request.save_dir.iterdir() if file.is_file() and file.suffix.lower() in extensions]
        if len(candidates)!=1:raise ValueError('Не удалось однозначно определить готовый файл этой задачи.')
    final=candidates[0]
    if not final.stat().st_size:raise ValueError('Загрузчик создал пустой файл.')
    on_status('Готово','Файл получен');on_progress(1,'100%');return final
