"""Compose generated video frames only. No network, model loading, or shell."""
import sys,json
from pathlib import Path
from PIL import Image,ImageDraw
Image.MAX_IMAGE_PIXELS=8_000_000
root=Path(sys.argv[1]).resolve(strict=True)
def local(value):
    p=Path(value)
    if p.is_symlink() or p.resolve().parent!=root:raise ValueError('Image path boundary')
    return p
manifest=local(sys.argv[2])
spec=json.loads(manifest.read_text(encoding='utf-8'))
if not isinstance(spec,list) or not 1<=len(spec)<=3:raise ValueError('Sheet count')
for sheet in spec:
    if not 1<=len(sheet['cells'])<=9:raise ValueError('Cell count')
    canvas=Image.new('RGB',(1440,900),(17,26,39));draw=ImageDraw.Draw(canvas)
    for index,cell in enumerate(sheet['cells']):
        file=local(cell['file'])
        if not file.name.startswith('frame-') or file.stat().st_size>2*1024**2:raise ValueError('Frame file')
        with Image.open(file) as image:
            if image.format!='JPEG':raise ValueError('JPEG required')
            image=image.convert('RGB');image.thumbnail((480,270))
            x=(index%3)*480;y=(index//3)*300
            canvas.paste(image,(x+(480-image.width)//2,y+(270-image.height)//2))
        seconds=float(cell['time']);label='#%d  %02d:%06.3f'%(index+1,int(seconds//60),seconds%60)
        draw.text((x+10,y+278),label,fill=(235,245,255))
    output=local(sheet['file'])
    if not output.name.startswith('sheet-') or output.suffix!='.jpg':raise ValueError('Output file')
    canvas.save(output,'JPEG',quality=85,optimize=True)
