# Video reader source notices

1.17 meme-image.py also uses the same externally configured Python/Pillow for
bounded decoding, pixel fingerprints and review previews. No additional package,
model, downloaded code or third-party meme image is bundled. meme-fixtures.py is
an explicit maintenance-only synthetic test generator; it may read an installed
Windows font, but no font file is redistributed. Learned images, review previews,
source IDs and private configuration are user data, excluded from public packages.

`video-source.mjs` uses a rewritten WBI signer and endpoint format based on
CZX2244/dsh-bilibili 0.8.0, commit c53af9dee30cf04ee759ac6857d5803196fb2a95.
The remainder of the controlled task/runtime integration is implemented here.
We do not install its plugin entry, login tools, cloud ASR, prompts, or vision routes.

1.15 overview tiling, bounded gap planning and the CPU worker are implemented
here; the contact-sheet concept was researched in Sacredbluedragon/dsh-bili-watch.
No code from its CLI, dependency installer, login or cache deletion is bundled.

Optional external dependencies: FFmpeg, Python, Pillow, FunASR, PyTorch, NumPy,
FSMN-VAD and SenseVoiceSmall model weights. These are configured by the local
maintainer and are not redistributed in this package. SenseVoiceSmall assets
used in the private deployment come from the official iic/SenseVoiceSmall
ModelScope repository with per-file revisions and SHA256 verification. Model
weight terms are separate from this source notice; this notice does not relicense
or claim MIT terms for any weights. Runtime model download/remote code is disabled.

MIT License

Copyright (c) 2026 CZX2244

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
