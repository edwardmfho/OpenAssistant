"""Stage the pinned upstream source and retain its original archive."""
import hashlib
import sys
import tarfile
from pathlib import Path
from urllib.request import urlopen

REVISION = "c6ee3e9fd"
ARCHIVE_HASH = "3ee94c454b5cf9aeba006410b1310be509e553e9233282019e44c233393d1a77"


def stage_source(destination: Path, staging: Path) -> None:
    url = f"https://codeload.github.com/searxng/searxng/tar.gz/{REVISION}"
    with urlopen(url, timeout=60) as response:
        archive = response.read()
    if hashlib.sha256(archive).hexdigest() != ARCHIVE_HASH:
        raise ValueError("SearXNG source archive checksum mismatch")

    source_archive = destination / "searxng-source.tar.gz"
    source_archive.write_bytes(archive)
    with tarfile.open(source_archive) as upstream:
        upstream.extractall(staging, filter="data")
    source = next(staging.glob("searxng-*"))
    source.joinpath("searx").rename(destination / "searx")
    source.joinpath("LICENSE").rename(destination / "LICENSE")
    destination.joinpath("searx", "version_frozen.py").write_text(
        f'VERSION_STRING = VERSION_TAG = "2026.11.21+{REVISION}"\n'
        f'DOCKER_TAG = "2026.11.21-{REVISION}"\n'
        'GIT_URL = "https://github.com/searxng/searxng"\n'
        'GIT_BRANCH = "master"\n',
        encoding="utf-8",
    )


if __name__ == "__main__":
    stage_source(Path(sys.argv[1]), Path(sys.argv[2]))
