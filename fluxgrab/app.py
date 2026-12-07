"""Compatibility launcher for the previous Python entrypoint."""
from pathlib import Path
import subprocess


def run():
    root = Path(__file__).resolve().parents[1]
    executable = root / 'dist' / 'win-unpacked' / 'FluxGrab.exe'
    if not executable.is_file():
        raise SystemExit('FluxGrab.exe не найден. Соберите приложение через npm run dist.')
    subprocess.Popen([str(executable)], cwd=executable.parent)


if __name__ == '__main__':
    run()
