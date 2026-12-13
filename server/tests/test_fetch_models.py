"""scripts/fetch_models.py: распаковка, проверка хэшей, локальный источник вместо скачивания."""
from __future__ import annotations

import hashlib
import importlib.util
import zipfile
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "fetch_models.py"


@pytest.fixture(scope="module")
def fm():
    spec = importlib.util.spec_from_file_location("fetch_models", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _zip(path: Path, members: dict[str, bytes]) -> Path:
    with zipfile.ZipFile(path, "w") as z:
        for name, data in members.items():
            z.writestr(name, data)
    return path


def test_extract_member_finds_nested_file(fm, tmp_path):
    z = _zip(tmp_path / "a.zip", {"20231211/rtmo-m/end2end.onnx": b"ONNX", "20231211/rtmo-m/readme.txt": b"r"})
    out = fm.extract_member(z, "end2end.onnx", tmp_path / "rtmo-m.onnx")
    assert out.read_bytes() == b"ONNX"


def test_extract_member_missing_is_error(fm, tmp_path):
    z = _zip(tmp_path / "a.zip", {"x.txt": b"x"})
    with pytest.raises(SystemExit):
        fm.extract_member(z, "end2end.onnx", tmp_path / "out.onnx")


def test_not_a_zip_is_explained(fm, tmp_path):
    html = tmp_path / "ckpts.zip"
    html.write_text("<!DOCTYPE html><title>Google Drive - Virus scan warning</title>")
    with pytest.raises(SystemExit) as e:
        fm.extract_member(html, "TrackNet_best.pt", tmp_path / "x.pt")
    assert "zip" in str(e.value).lower()


def test_download_from_file_url(fm, tmp_path):
    src = tmp_path / "src.bin"
    src.write_bytes(b"abc" * 1000)
    dest = fm.download([src.as_uri()], tmp_path / "dl" / "out.bin")
    assert dest.read_bytes() == b"abc" * 1000
    assert not list((tmp_path / "dl").glob("*.part"))


def test_download_tries_mirror(fm, tmp_path):
    src = tmp_path / "src.bin"
    src.write_bytes(b"ok")
    dest = fm.download([(tmp_path / "missing.bin").as_uri(), src.as_uri()], tmp_path / "out.bin")
    assert dest.read_bytes() == b"ok"


def test_rtmo_from_local_zip_with_hash_check(fm, tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _zip(src / fm.RTMO_ZIP, {"deep/end2end.onnx": b"model"})
    models = tmp_path / "models"
    good = hashlib.sha256(b"model").hexdigest()
    out = fm.fetch_rtmo(models, source=src, expected=good)
    assert out == models / "rtmo-m.onnx" and out.read_bytes() == b"model"
    # уже есть: второй раз ничего не делает
    assert fm.fetch_rtmo(models, source=None, expected=good) == out


def test_hash_mismatch_is_error_and_file_removed(fm, tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    (src / "rtmo-m.onnx").write_bytes(b"other")
    models = tmp_path / "models"
    with pytest.raises(SystemExit):
        fm.fetch_rtmo(models, source=src, expected="0" * 64)
    assert not (models / "rtmo-m.onnx").exists()


def test_tracknet_pt_from_local_dir_without_convert(fm, tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    (src / "TrackNet_best.pt").write_bytes(b"weights")
    models = tmp_path / "models"
    out = fm.fetch_tracknet(models, source=src, expected=None, convert=False)
    assert out == models / "TrackNet_best.pt" and out.read_bytes() == b"weights"


def test_tracknet_pt_from_local_ckpts_zip(fm, tmp_path):
    src = tmp_path / "src"
    src.mkdir()
    _zip(src / fm.TRACKNET_ZIP, {"ckpts/TrackNet_best.pt": b"w", "ckpts/InpaintNet_best.pt": b"i"})
    models = tmp_path / "models"
    out = fm.fetch_tracknet(models, source=src, expected=hashlib.sha256(b"w").hexdigest(), convert=False)
    assert out.read_bytes() == b"w"


def test_existing_onnx_skips_tracknet(fm, tmp_path):
    models = tmp_path / "models"
    models.mkdir()
    (models / "tracknetv3.onnx").write_bytes(b"done")
    assert fm.fetch_tracknet(models, source=None, expected=None, convert=True) == models / "tracknetv3.onnx"
