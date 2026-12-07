from pathlib import Path
import json
import os
import threading

class HistoryStore:
    def __init__(self,app_name='fluxgrab',limit=10,base_dir=None):
        self.limit=limit;self.base_dir=Path(base_dir) if base_dir else Path.home()/f'.{app_name}';self.base_dir.mkdir(parents=True,exist_ok=True);self.history_file=self.base_dir/'history.json';self.lock=threading.RLock()
    def load(self):
        with self.lock:
            if not self.history_file.exists():return []
            try:data=json.loads(self.history_file.read_text(encoding='utf-8'))
            except (OSError,ValueError):return []
            return [item for item in data if isinstance(item,str)][:self.limit] if isinstance(data,list) else []
    def add(self,url):
        with self.lock:
            items=[url,*[item for item in self.load() if item!=url]][:self.limit];temporary=self.history_file.with_suffix('.tmp');temporary.write_text(json.dumps(items,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(temporary,self.history_file);return items
