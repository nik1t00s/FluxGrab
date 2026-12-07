"""Synthetic media served only on loopback for real yt-dlp/FFmpeg tests."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time

def create_media(root):
    root.mkdir(parents=True,exist_ok=True)
    def ffmpeg(args):subprocess.run(['ffmpeg','-v','error',*args],check=True,capture_output=True,cwd=root,creationflags=subprocess.CREATE_NO_WINDOW if sys.platform=='win32' else 0)
    ffmpeg(['-f','lavfi','-i','testsrc2=size=640x360:rate=24','-f','lavfi','-i','sine=frequency=440','-t','3','-c:v','libx264','-preset','ultrafast','-c:a','aac',str(root/'clip.mp4')])
    ffmpeg(['-i',str(root/'clip.mp4'),'-frames:v','1',str(root/'cover.jpg')])
    ffmpeg(['-i',str(root/'clip.mp4'),'-map','0','-c','copy','-f','dash','-seg_duration','1',str(root/'dash.mpd')])
    (root/'video.html').write_text('<!doctype html><html><head><title>Studio motion · локальный пример</title><meta property="og:image" content="/cover.jpg"/></head><body><video controls poster="/cover.jpg"><source src="/clip.mp4" type="video/mp4"/></video></body></html>',encoding='utf-8')
    (root/'slow.html').write_text('<html><head><title>Slow synthetic clip</title></head><body><video src="/slow.mp4"></video></body></html>',encoding='utf-8')
    (root/'slow.mp4').write_bytes((root/'clip.mp4').read_bytes()+b'\0'*3*1024*1024)
    return root

class Handler(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        if self.path.startswith('/wait.html'):
            time.sleep(5);self.path='/video.html'
        if self.path.startswith('/slow.mp4'):
            file=Path(self.directory)/'slow.mp4';self.send_response(200);self.send_header('Content-Type','video/mp4');self.send_header('Content-Length',str(file.stat().st_size));self.end_headers()
            try:
                with file.open('rb') as source:
                    while chunk:=source.read(16384):self.wfile.write(chunk);self.wfile.flush();time.sleep(.025)
            except (BrokenPipeError,ConnectionResetError):pass
            return
        try:super().do_GET()
        except (BrokenPipeError,ConnectionResetError):pass

def start_server(root):
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=str(root)));threading.Thread(target=server.serve_forever,daemon=True).start();return server

def main():
    root=create_media(Path(sys.argv[1]));server=start_server(root);print(json.dumps({'port':server.server_port}),flush=True)
    try:
        for line in sys.stdin:
            if json.loads(line).get('stop'):break
    finally:server.shutdown();server.server_close()
if __name__=='__main__':main()

