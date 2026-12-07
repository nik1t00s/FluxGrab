"""Bounded thumbnail conversion without GUI imports."""
import base64
from io import BytesIO
import requests
from PIL import Image,ImageOps
from fluxgrab.services.downloader import is_valid_video_url

def load_preview_image(url,size=(640,360)):
    if not is_valid_video_url(url):return None
    try:
        with requests.get(url,stream=True,timeout=(5,8)) as response:
            response.raise_for_status();content=bytearray()
            for chunk in response.iter_content(65536):
                content.extend(chunk)
                if len(content)>4*1024*1024:return None
        with Image.open(BytesIO(content)) as source:
            if source.width*source.height>20_000_000:return None
            image=ImageOps.exif_transpose(source).convert('RGB');image.thumbnail(size,Image.Resampling.LANCZOS);stream=BytesIO();image.save(stream,format='JPEG',quality=82)
        return 'data:image/jpeg;base64,'+base64.b64encode(stream.getvalue()).decode('ascii')
    except (OSError,ValueError,requests.RequestException,Image.DecompressionBombError):return None
