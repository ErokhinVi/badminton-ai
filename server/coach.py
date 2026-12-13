"""Grounded exercise recommendations. Inference is offline and cannot write user-facing text."""

import hashlib
import logging
import shutil
import tempfile
import threading
from bisect import bisect_left
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from urllib.request import urlopen

import numpy as np

from .analysis import regions

MODEL = "Qwen3-0.6B"
CACHE = Path.home() / ".cache" / "badminton-ai" / MODEL
BASE = (
    "https://huggingface.co/onnx-community/Qwen3-0.6B-ONNX-OPT/resolve/"
    "4799e655597b49210adb5c1ebe5b9d3bd04005a0/"
)
FILES = {
    "tokenizer.json": "40ae5d1ee027b985684a3bbeef4ee16b2b5697d1d90658bec5bc5d2a73018bd7",
    "onnx/model_q4.onnx": "be5f0d8d03ac387bdd2d2582e4e114ca3c23a44b70bf03be609844542107745c",
    "onnx/model_q4.onnx_data": "22f7763f31c1be426affc5b14cc37aa9c1c48e29d8ff043551a20606bd105e0f",
}
_lock = threading.Lock()


@dataclass(frozen=True)
class Drill:
    title: str
    options: tuple[str, str]


DRILLS = {
    "rear": Drill(
        "Возврат из задней зоны",
        (
            (
                "2 минуты без волана. Из центра по очереди выходите в задние углы. "
                "После замаха возвращайтесь к центру."
            ),
            (
                "3 минуты. Попросите партнера направлять волан к задней линии. "
                "Отвечайте высоко и успевайте вернуться к центру до следующего удара."
            ),
        ),
    ),
    "net": Drill(
        "Выход к сетке",
        (
            (
                "2 минуты. Из центра выходите к сетке по очереди справа и слева. "
                "После каждого выпада возвращайтесь в исходную точку."
            ),
            (
                "3 минуты. Партнер набрасывает волан к сетке то справа, то слева. "
                "Ответьте коротко и отойдите на шаг."
            ),
        ),
    ),
    "front": Drill(
        "Смена мест в паре",
        (
            (
                "2 минуты без волана. Встаньте друг за другом. По сигналу встаньте бок о бок. "
                "По следующему сигналу вернитесь к первой расстановке и поменяйтесь ролями."
            ),
            (
                "3 минуты. Один из вас играет у сетки, второй прикрывает заднюю зону. "
                "После каждого розыгрыша меняйтесь ролями."
            ),
        ),
    ),
    "side": Drill(
        "Защита в паре",
        (
            (
                "2 минуты. Встаньте бок о бок. По сигналу смещайтесь вместе вправо "
                "или влево, оставляя между собой одинаковое расстояние."
            ),
            (
                "3 минуты. Встаньте бок о бок и попросите соперника играть в середину. "
                "Кто берет волан, заранее говорит «я»."
            ),
        ),
    ),
    "duration": Drill(
        "Удержание волана в игре",
        (
            (
                "3 минуты. Сыграйте на одной продольной половине корта. "
                "Считайте удары подряд и попробуйте улучшить свой результат."
            ),
            (
                "2 минуты. Обменивайтесь высокими ударами без атаки. "
                "После каждой паузы начинайте снова и считайте удары подряд."
            ),
        ),
    ),
}


def _count(selected, measured, total):
    if measured == 1:
        return "В этом розыгрыше"
    qualifier = " с данными" if measured < total else ""
    return f"В {selected} из {measured} розыгрышей{qualifier}"


def _facts(report):
    rallies = report.get("rallies", [])
    if not rallies:
        return []
    players = report.get("players", [])
    me, mate = report.get("me", 0), report.get("mate")
    times = [row[0] for row in players]
    endings, formation = {}, {}
    for i, rally in enumerate(rallies):
        begin, end = bisect_left(times, rally["start"]), bisect_left(times, rally["end"])
        zones = regions(players[begin:end], [rally], me, mate)
        if zones["ends"][0] is not None:
            endings[i] = zones["ends"][0]
        front, side = zones["front"], zones["side"]
        if mate is not None and front + side >= 3 and front != side:
            formation[i] = "front" if front > side else "side"

    facts = []
    # Depth is relative to each half, so switching ends never swaps back and front.
    for key, zones, label in [
        ("rear", {0, 1, 10, 11}, "в задней трети"),
        ("net", {4, 5, 6, 7}, "в передней трети"),
    ]:
        ids = [i for i, zone in endings.items() if zone in zones]
        if ids:
            count = _count(len(ids), len(endings), len(rallies))
            facts.append((key, f"{count} последняя отметка была {label} вашей половины корта.", ids))
            break
    if formation:
        front = sum(value == "front" for value in formation.values())
        key = "front" if 2 * front >= len(formation) else "side"
        ids = [i for i, value in formation.items() if value == key]
        label = "друг за другом" if key == "front" else "бок о бок"
        count = _count(len(ids), len(formation), len(rallies))
        facts.append((key, f"{count} вы с партнером чаще стояли {label}.", ids))
    lengths = [round(r["end"] - r["start"], 3) for r in rallies]
    longest = max(lengths)
    if longest > 0:
        seconds = f"{round(max(longest, 0.1), 1):g}".replace(".", ",")
        ids = [i for i, value in enumerate(lengths) if value == longest]
        label = "Самый длинный розыгрыш" if len(lengths) > 1 else "Розыгрыш"
        facts.append(("duration", f"{label} занял {seconds} с.", ids))
    return facts


def _verified(path, digest):
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == digest


def install():
    """Explicit provisioning only. The request path never downloads anything."""
    CACHE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CACHE) as folder:
        for name, digest in FILES.items():
            path = CACHE / Path(name).name
            if _verified(path, digest):
                continue
            tmp = Path(folder) / path.name
            with urlopen(BASE + name, timeout=90) as response, tmp.open("wb") as stream:
                shutil.copyfileobj(response, stream)
            if not _verified(tmp, digest):
                raise RuntimeError(f"Не совпала контрольная сумма {path.name}")
            tmp.replace(path)


@lru_cache(maxsize=1)
def _model():
    if not all(_verified(CACHE / Path(name).name, sha) for name, sha in FILES.items()):
        raise FileNotFoundError(MODEL)
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(CACHE / "tokenizer.json"))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(
        str(CACHE / "model_q4.onnx"), sess_options=options, providers=["CPUExecutionProvider"]
    )
    return tokenizer, session


def _choose(key, fact):
    tokenizer, session = _model()
    drill = DRILLS[key]
    a, b = drill.options
    # Reverse the two choices to reduce position bias. No text generation or parsing.
    prompts = []
    for first, second in [(a, b), (b, a)]:
        text = (
            "<|im_start|>system\nТы тренер по бадминтону. Выбери одно упражнение, "
            "которое лучше подходит к наблюдению. Ответь только A или B.<|im_end|>\n"
            f"<|im_start|>user\n{drill.title}. {fact}\nA. {first}\nB. {second}<|im_end|>\n"
            "<|im_start|>assistant\n<think>\n\n</think>\n\n"
        )
        prompts.append(tokenizer.encode(text).ids)
    inputs = np.full((2, max(map(len, prompts))), tokenizer.token_to_id("<|endoftext|>"), dtype=np.int64)
    mask = np.zeros_like(inputs)
    for i, ids in enumerate(prompts):
        inputs[i, -len(ids) :] = ids
        mask[i, -len(ids) :] = 1
    feed = {
        "input_ids": inputs,
        "attention_mask": mask,
        "num_logits_to_keep": np.asarray(1, dtype=np.int64),
    }
    empty = np.empty((2, 8, 0, 128), np.float32)
    feed.update({i.name: empty for i in session.get_inputs() if i.name.startswith("past_key_values.")})
    logits = session.run(["logits"], feed)[0]
    letters = [tokenizer.token_to_id(letter) for letter in "AB"]
    scores = logits[:, -1, letters]
    if not np.isfinite(scores).all():
        raise ValueError("Invalid Qwen scores")
    return int(np.argmax(scores[0] + scores[1, ::-1]))


def suggest(report):
    facts = _facts(report)
    if not facts:
        return {"source": "rules", "items": []}
    try:
        with _lock:
            choices = [_choose(key, fact) for key, fact, _ in facts]
        source = MODEL
    except Exception as exc:  # noqa: BLE001 - optional ONNX provider can fail on unsupported hardware
        logging.getLogger(__name__).info("Coach fallback: %s", type(exc).__name__)
        # Pick an appropriate drill even when running without the optional model.
        choices = [int(key in ("rear", "net") and report.get("mate") is not None) for key, _, _ in facts]
        source = "rules"
    return {
        "source": source,
        "items": [
            {"title": DRILLS[key].title, "fact": fact, "exercise": DRILLS[key].options[index], "ids": ids}
            for (key, fact, ids), index in zip(facts, choices)
        ],
    }


if __name__ == "__main__":
    install()
    print(CACHE)
