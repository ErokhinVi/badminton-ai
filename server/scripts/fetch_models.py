#!/usr/bin/env python
"""Скачать веса моделей из официальных источников и перевести TrackNetV3 в ONNX.

    python scripts/fetch_models.py                       # в BAI_MODELS_DIR (~/.cache/badminton-ai)
    python scripts/fetch_models.py --from ~/Downloads    # взять уже скачанные файлы из папки
    python scripts/fetch_models.py --models-dir ./models --no-verify

Что кладется в папку моделей:
- rtmo-m.onnx: RTMO-m (люди и 17 точек скелета), Apache-2.0. Архив ONNX из OpenMMLab (как в rtmlib),
  запасное зеркало на Hugging Face (Tau-J/RTMPose, его же использует rtmlib).
- TrackNet_best.pt → tracknetv3.onnx: TrackNetV3 (волан), MIT. Архив TrackNetV3_ckpts.zip с Google Drive
  по ссылке из README репозитория qaz812345/TrackNetV3. Для перевода в ONNX нужен torch: pip install '.[convert]'.

Если сеть закрыта: скачайте архивы вручную (ссылки ниже) в одну папку и запустите с --from этой папкой.
В папке подойдут: rtmo-m.onnx или архив RTMO, TrackNet_best.pt или TrackNetV3_ckpts.zip.
"""
from __future__ import annotations

import argparse
import hashlib
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parents[1]

RTMO_ZIP = "rtmo-m_16xb16-600e_body7-640x640-39e78cc4_20231211.zip"
RTMO_URLS = [
    f"https://download.openmmlab.com/mmpose/v1/projects/rtmo/onnx_sdk/{RTMO_ZIP}",
    f"https://huggingface.co/Tau-J/RTMPose/resolve/main/rtmo/onnx_sdk/{RTMO_ZIP}",
]
TRACKNET_ZIP = "TrackNetV3_ckpts.zip"
TRACKNET_GDRIVE_ID = "1CfzE87a0f6LhBp0kniSl1-89zaLCZ8cA"
TRACKNET_URLS = [
    f"https://drive.usercontent.google.com/download?id={TRACKNET_GDRIVE_ID}&export=download&confirm=t",
    f"https://drive.google.com/uc?export=download&id={TRACKNET_GDRIVE_ID}&confirm=t",
]
TRACKNET_PAGE = f"https://drive.google.com/file/d/{TRACKNET_GDRIVE_ID}/view"

# SHA-256 файлов, с которыми проверен пайплайн (12.12.2026).
# Если авторы перевыложат веса, хэш не сойдется: проверьте источник и запустите с --no-verify.
SHA256 = {
    "rtmo-m.onnx": "1546f4d0ec896b437f09ff23456051ab65bb0f55f40132adea47ed05e195a774",
    "TrackNet_best.pt": "df867641a02712b021f04548ff4b1208ddfdb47f629ab2094ceb978667e83b1a",
}


def say(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def check_hash(path: Path, expected: str | None) -> None:
    if expected is None:
        return
    got = sha256(path)
    if got != expected:
        path.unlink(missing_ok=True)
        raise SystemExit(
            f"{path.name}: хэш не сошелся\n  ждали    {expected}\n  получили {got}\n"
            "Файл удален. Проверьте источник; если он правильный, запустите с --no-verify."
        )


def download(urls: list[str], dest: Path) -> Path:
    """Качает первый доступный адрес во временный файл и переименовывает. Ошибка, если не вышло ни одного."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    errors = []
    for url in urls:
        say(f"скачиваем {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "badminton-ai-fetch-models"})
            with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
                total = int(r.headers.get("Content-Length") or 0)
                done = 0
                step = 0
                while True:
                    block = r.read(1 << 20)
                    if not block:
                        break
                    f.write(block)
                    done += len(block)
                    if total and done * 10 // total > step:
                        step = done * 10 // total
                        say(f"  {done / 1e6:.0f} / {total / 1e6:.0f} МБ")
            part.replace(dest)
            return dest
        except OSError as e:
            part.unlink(missing_ok=True)
            errors.append(f"{url}: {e}")
            say(f"  не вышло: {e}")
    raise SystemExit("не удалось скачать ни с одного адреса:\n  " + "\n  ".join(errors))


def extract_member(zip_path: Path, suffix: str, dest: Path) -> Path:
    """Достает из архива первый файл, чье имя кончается на suffix."""
    if not zipfile.is_zipfile(zip_path):
        head = zip_path.read_bytes()[:200]
        hint = " (похоже на HTML-страницу: Google Drive не отдал файл)" if b"<" in head else ""
        raise SystemExit(f"{zip_path} не zip-архив{hint}. Скачайте его вручную и запустите с --from")
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if n.endswith(suffix) and not n.endswith("/")]
        if not names:
            raise SystemExit(f"в {zip_path.name} нет файла *{suffix}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        with z.open(names[0]) as src, open(part, "wb") as out:
            shutil.copyfileobj(src, out, 1 << 20)
        part.replace(dest)
    return dest


def _copy(src: Path, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    shutil.copyfile(src, part)
    part.replace(dest)
    return dest


def fetch_rtmo(models_dir: Path, source: Path | None, expected: str | None = SHA256["rtmo-m.onnx"]) -> Path:
    dest = Path(models_dir) / "rtmo-m.onnx"
    if dest.exists():
        say(f"{dest} уже есть")
        return dest
    if source and (source / "rtmo-m.onnx").exists():
        _copy(source / "rtmo-m.onnx", dest)
    elif source and (source / RTMO_ZIP).exists():
        extract_member(source / RTMO_ZIP, "end2end.onnx", dest)
    else:
        with tempfile.TemporaryDirectory() as td:
            z = download(RTMO_URLS, Path(td) / RTMO_ZIP)
            extract_member(z, "end2end.onnx", dest)
    check_hash(dest, expected)
    say(f"готово: {dest}")
    return dest


def _check_tracknet_onnx(path: Path) -> None:
    import onnxruntime as ort

    sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    inp = sess.get_inputs()[0]
    if inp.name != "x" or list(inp.shape[1:]) != [27, 288, 512]:
        raise SystemExit(f"{path}: неожиданный вход модели {inp.name} {inp.shape}")


def convert_tracknet(pt: Path, onnx: Path) -> Path:
    sys.path.insert(0, str(SERVER_DIR))
    try:
        from bai.pipeline.shuttle import export_onnx
    except ImportError as e:
        raise SystemExit(f"не импортируется bai.pipeline.shuttle: {e}")
    try:
        import torch  # noqa: F401
    except ImportError:
        raise SystemExit("для перевода TrackNet в ONNX нужен torch: pip install '.[convert]' (из папки server)")
    part = onnx.with_name(onnx.stem + ".part.onnx")
    say("переводим TrackNet в ONNX (нужно около минуты)")
    export_onnx(pt, part)
    _check_tracknet_onnx(part)
    part.replace(onnx)
    return onnx


def fetch_tracknet(
    models_dir: Path, source: Path | None, expected: str | None = SHA256["TrackNet_best.pt"], convert: bool = True,
) -> Path:
    models_dir = Path(models_dir)
    onnx = models_dir / "tracknetv3.onnx"
    if onnx.exists():
        say(f"{onnx} уже есть")
        return onnx
    pt = models_dir / "TrackNet_best.pt"
    if not pt.exists():
        if source and (source / "TrackNet_best.pt").exists():
            _copy(source / "TrackNet_best.pt", pt)
        elif source and (source / TRACKNET_ZIP).exists():
            extract_member(source / TRACKNET_ZIP, "TrackNet_best.pt", pt)
        else:
            with tempfile.TemporaryDirectory() as td:
                try:
                    z = download(TRACKNET_URLS, Path(td) / TRACKNET_ZIP)
                except SystemExit as e:
                    raise SystemExit(f"{e}\nСкачайте {TRACKNET_ZIP} вручную: {TRACKNET_PAGE}\nи запустите с --from папкой")
                extract_member(z, "TrackNet_best.pt", pt)
        check_hash(pt, expected)
    if not convert:
        return pt
    convert_tracknet(pt, onnx)
    say(f"готово: {onnx}")
    return onnx


def main(argv: list[str] | None = None) -> int:
    sys.path.insert(0, str(SERVER_DIR))
    from bai.config import load_settings

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models-dir", type=Path, default=None, help="куда класть (по умолчанию BAI_MODELS_DIR)")
    ap.add_argument("--from", dest="source", type=Path, default=None, help="папка с уже скачанными файлами")
    ap.add_argument("--no-verify", action="store_true", help="не сверять SHA-256")
    ap.add_argument("--no-convert", action="store_true", help="не переводить TrackNet в ONNX (оставить .pt)")
    a = ap.parse_args(argv)
    models = (a.models_dir or load_settings().models_dir).expanduser().resolve()
    models.mkdir(parents=True, exist_ok=True)
    source = a.source.expanduser().resolve() if a.source else None
    say(f"папка моделей: {models}")
    fetch_rtmo(models, source, None if a.no_verify else SHA256["rtmo-m.onnx"])
    fetch_tracknet(models, source, None if a.no_verify else SHA256["TrackNet_best.pt"], convert=not a.no_convert)
    say("все модели на месте")
    return 0


if __name__ == "__main__":
    sys.exit(main())
