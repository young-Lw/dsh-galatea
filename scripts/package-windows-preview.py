"""Rebuild a Windows preview ZIP from an approved Galatea release tree."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


MANIFEST = "CANDIDATE-MANIFEST.json"


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def release_files(source):
    receipt = source / MANIFEST
    if receipt.resolve(strict=True) != receipt:
        raise ValueError("Unexpected manifest link")
    raw = receipt.read_bytes()
    manifest = json.loads(raw)
    if manifest.get("format") != 1 or manifest.get("kind") != "local-install-candidate":
        raise ValueError("Unsupported release manifest")
    seen = {MANIFEST.lower()}
    result = {MANIFEST: raw}
    for row in manifest["files"]:
        name = row["path"]
        parts = name.split("/")
        if (name.lower() in seen or
                any(not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", part)
                    or part.endswith(".") or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", part, re.I)
                    for part in parts)):
            raise ValueError("Invalid or duplicate release path")
        file = source.joinpath(*parts)
        if file.resolve(strict=True) != file or not file.is_file():
            raise ValueError("Unexpected link or directory in manifest")
        data = file.read_bytes()
        if len(data) != row["bytes"] or checksum(data) != row["sha256"]:
            raise ValueError(f"Release bytes differ: {name}")
        seen.add(name.lower())
        result[name] = data
    return result


def write_preview(source, output):
    entries = release_files(source.resolve(strict=True))
    if output.exists():
        raise FileExistsError(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        pending = Path(work) / "candidate.zip"
        with ZipFile(pending, "x") as archive:
            for name, data in sorted(entries.items()):
                info = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        with ZipFile(pending) as archive:
            if sorted(archive.namelist()) != sorted(entries):
                raise ValueError("ZIP contents differ from the release manifest")
            for name, expected in entries.items():
                if archive.read(name) != expected:
                    raise ValueError(f"ZIP readback differs: {name}")
        # Windows rename refuses an existing target, including on FAT/exFAT.
        if os.name == "nt":
            os.rename(pending, output)
        else:
            os.link(pending, output)
    return checksum(output.read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(f"{write_preview(args.source, args.output)}  {args.output.name}")
