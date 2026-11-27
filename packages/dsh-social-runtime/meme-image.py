"""Bounded local decoding for meme review. No network, model or account access."""
import sys, json, hashlib, warnings
from pathlib import Path
from PIL import Image, ImageOps, ImageDraw

Image.MAX_IMAGE_PIXELS = 16_000_000
warnings.simplefilter('error', Image.DecompressionBombWarning)

def inspect(src, dst):
    if Path(src).stat().st_size > 8 * 1024 * 1024:
        raise ValueError('too-large')
    with Image.open(src) as im:
        if im.format not in ('PNG', 'JPEG', 'GIF', 'WEBP'):
            raise ValueError('format')
        count = getattr(im, 'n_frames', 1)
        if count > 300:
            raise ValueError('frames')
        # All frames up to nine; longer animation is explicitly held for confirmation.
        times = list(range(count)) if count <= 9 else [0, count // 2, count - 1]
        frames, pixel = [], hashlib.sha256()
        decoded = 0
        for i in times:
            im.seek(i)
            rgba = ImageOps.exif_transpose(im.convert('RGBA'))
            frame = Image.new('RGBA', rgba.size, 'white')
            frame.alpha_composite(rgba)
            frame = frame.convert('RGB')
            if frame.width * frame.height > 16_000_000:
                raise ValueError('pixels')
            decoded += frame.width * frame.height
            if decoded > 40_000_000:
                raise ValueError('total-pixels')
            pixel.update(str(frame.size).encode())
            # Alpha changes can change a meme's visible wording. Never merge
            # two files merely because their hidden RGB channels coincide.
            pixel.update(rgba.tobytes())
            pixel.update(str(im.info.get('duration', 0) if count > 1 else 0).encode())
            if len(times) <= 1:
                frame.thumbnail((768, 768))
            else:
                frame.thumbnail((360, 360))
            frames.append(frame.copy())
        small = frames[0].convert('L').resize((17, 16))
        values = list(small.getdata())
        bits = ''.join('1' if values[y*17+x] > values[y*17+x+1] else '0'
                       for y in range(16) for x in range(16))
        perceptual = format(int(bits, 2), '064x')
        if len(frames) == 1:
            sheet = frames[0]
        else:
            cols = min(3, len(frames))
            sheet = Image.new('RGB', (cols*380, ((len(frames)+cols-1)//cols)*390), 'white')
            draw = ImageDraw.Draw(sheet)
            for n, (frame, i) in enumerate(zip(frames, times)):
                x, y = (n % cols)*380, (n // cols)*390
                sheet.paste(frame, (x, y+25))
                draw.text((x+4, y+5), f'frame {i+1}/{count}', fill='black')
        sheet.save(dst, format='JPEG', quality=85)
        return dict(pixelHash=pixel.hexdigest() if count <= 9 else None,
                    perceptual=perceptual, width=im.width, height=im.height,
                    frames=count, reviewedFrames=len(times), complete=count <= 9)

if __name__ == '__main__':
    try:
        print(json.dumps(inspect(sys.argv[1], sys.argv[2])))
    except Exception:
        print(json.dumps({'error': 'MEME_IMAGE_DECODE_FAILED'}))
        sys.exit(2)
