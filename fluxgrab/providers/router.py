"""Provider identity and private-source handling."""
from urllib.parse import urlparse
from . import mts

def is_mts_url(url):
    if not isinstance(url,str):return False
    try:host=(urlparse(url.strip()).hostname or '').lower().rstrip('.')
    except ValueError:return False
    return any(host==domain or host.endswith('.'+domain) for domain in ('mts-link.ru','webinar.ru'))

def inspect_record(url):
    mts.validate_record_url(url)
    record=mts._extract_mts_link_info(url)
    if record:
        title,sources,_=record
        unknown=any(s.kind=='unknown' for s in sources)
        return {'title':mts.redact_text(title,url),'duration_text':'Запись встречи','webpage_url':mts.redact_url(url),'thumbnail_url':None,'preview':None,'extractor':'МТС Линк','provider':'mts','formats':[],'video_tracks':None if unknown else sum(s.kind=='video' for s in sources),'audio_tracks':None if unknown else sum(s.kind=='audio' for s in sources),'sources_count':len(sources),'_source_url':url}
    # Older non-record-new links use the provider's yt-dlp fallback at download time.
    return {'title':'Запись МТС Линк','duration_text':'Запись встречи','webpage_url':mts.redact_url(url),'thumbnail_url':None,'preview':None,'extractor':'МТС Линк','provider':'mts','formats':[],'video_tracks':None,'audio_tracks':None,'sources_count':None,'_source_url':url}

def public(value):
    if isinstance(value,dict):return {key:public(item) for key,item in value.items() if not key.startswith('_')}
    if isinstance(value,list):return [public(item) for item in value]
    return value
