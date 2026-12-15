"""Locate and read a pair of integers. No camera-specific templates or fonts."""

from functools import lru_cache

import cv2
import numpy as np


def locations(g):
    h, w = g.shape
    # Threshold each direction separately. Require a pair of rows;
    # the baseline and height must agree even if only one goes to two digits.
    seen = set()
    for bright in (True, False):
        src = g if bright else 255 - g
        for threshold in (168, 104, 200):
            mask = cv2.threshold(src, threshold, 255, cv2.THRESH_BINARY)[1]
            _, _, components, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
            stats = components[1:, :4]
            x, y, b, d = stats.T
            ok = (
                (d >= 7)
                & (d < h * 0.38)
                & (b >= d * 0.12)
                & (b <= d * 1.03)
                & (y > 0)
                & (x > 0)
                & (x + b < w)
                & (y + d < h)
            )
            cand = stats[ok]
            if len(cand) < 2 or len(cand) > 70:
                continue
            x, y, b, d = cand.T
            u = y + d * 0.5
            size = np.maximum(d[:, None], d)
            match = abs(d[:, None] - d) <= 0.23 * size
            same = match & (abs(u[:, None] - u) < 0.18 * size)
            prev = same & (x[:, None] >= x + b - 1) & (x[:, None] - (x + b) < 0.42 * size) & (x[:, None] > x)
            adj = prev.any(1)
            heads = (~adj) | (~prev[prev.argmax(1)].any(1))
            end = (~prev.any(0)) & heads
            left = np.where(adj, x[prev.argmax(1)], x)
            width = x + b - left
            centers = left + width / 2
            dist = u - u[:, None]
            pair = (
                match
                & (abs(centers[:, None] - centers) < 0.47 * size)
                & (dist > 1.08 * size)
                & (dist < 2.8 * size)
            )
            pair &= end[None, :] & end[:, None] & (width[:, None] < 1.8 * size) & (width < 1.8 * size)
            for a, j in zip(*np.where(pair), strict=True):
                key = round((centers[a] + centers[j]) * 0.5), round(u[a]), round(u[j]), bright
                if key not in seen:
                    seen.add(key)
                    yield key


def normalize(ink):
    # Glyphs differ in width, weight and contrast between venues.
    im = cv2.resize(ink.astype(np.float32), (16, 28), interpolation=cv2.INTER_AREA)
    im = cv2.GaussianBlur(im, (5, 5), 0.85)
    im -= im.mean()
    return im.ravel() / max(0.001, np.linalg.norm(im))


@lru_cache(maxsize=1)
def examples():
    bank = []
    for d in range(10):
        choices = []
        for font in (0, 1, 2, 3, 4, 5):
            for thickness in (0.058, 0.09, 0.13, 0.18, 0.23):
                im = np.zeros((120, 128), np.uint8)
                scale = 68 / cv2.getTextSize(str(d), font, 1, 1)[0][1]
                cv2.putText(im, str(d), (6, 93), font, scale, 255, round(68 * thickness), 16)
                x, y, w, h = cv2.boundingRect((im > 96).astype(np.uint8))
                choices.append(normalize(im[y : y + h, x : x + w]))
        bank.append(choices)
    return np.stack(bank)


def split(g, cx, cy, spacing, bright):
    rx = round(spacing * 0.53)
    ry = round(spacing * 0.43)
    block = g[max(0, cy - ry) : cy + ry, max(0, cx - rx) : cx + rx]
    if min(block.shape) < 6:
        return
    src = block if bright else 255 - block
    a, b = src.shape
    # Ignore neighbour columns when finding ink and paper.
    center = src[a // 6 : a - a // 6, b // 5 : b - b // 5]
    ranked = np.sort(center.ravel())
    lo, hi = int(ranked[len(ranked) // 5]), int(ranked[-len(ranked) // 18])
    if hi - lo < 49:
        return
    cut = (lo + hi) // 2
    mask = (src > cut).astype(np.uint8)
    _, _, boxes, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    ok = []
    for x, y, w, h, area in boxes[1:]:
        if abs(y + h * 0.5 - a * 0.5) > 0.15 * spacing or not 0.32 * spacing <= h <= 0.91 * spacing:
            continue
        if w < 0.10 * h or w > 1.8 * h or area < w * h * 0.19:
            continue
        if abs(x + w * 0.5 - b * 0.5) > 0.38 * spacing or x == 0 or x + w == b:
            continue
        ok.append((x, y, w, h))
    if not 1 <= len(ok) <= 2:
        return
    ok.sort()
    if len(ok) == 1:
        x, y, w, h = ok[0]
        if w > h * 0.87:
            msk = mask[y : y + h, x : x + w]
            u = msk[:, w // 3 : w - w // 3].sum(0)
            if not len(u) or u.min() > h * 0.21:
                return
            pivot = w // 3 + u.argmin()
            ok = []
            for left, right in [(0, pivot), (pivot, w)]:
                dx, dy, dw, dh = cv2.boundingRect(msk[:, left:right])
                if dh < h * 0.8 or dw < 2:
                    return
                ok.append((left + x + dx, y + dy, dw, dh))
    x0 = ok[0][0]
    x1 = ok[-1][0] + ok[-1][2]
    if abs((x0 + x1 - b) * 0.5) > spacing * 0.18:
        return
    bank = []
    for x, y, w, h in ok:
        q = src[y : y + h, x : x + w]
        raw = (q.astype(np.float32) - lo) / (hi - lo)
        ink = raw.clip(0, 1)
        bank.append(ink)
    return bank


def score_digit(ink):
    corr = (examples() @ normalize(ink)).max(1)
    h, w = ink.shape
    center = ink[h // 3 : h - h // 3]
    column = center[:, w // 3 : w - w // 3].min(1)
    # Open, tall, empty centre between parallel strokes.
    white = (
        center[:, 0 : w // 3 + 1].max(1).mean() > 0.65 and center[:, w - w // 3 - 1 :].max(1).mean() > 0.65
    )
    # A four has a narrow stem on the right below its crossbar. Six has a bowl.
    if corr[4] > 0.52 and corr[6] > 0.50 and w >= 5:
        bottom = ink[-max(2, h // 6) :]
        if bottom[:, : w // 2].mean() < 0.22 and bottom[:, w // 2 :].max(1).mean() > 0.65:
            corr[4] = max(corr[4], 0.85)
    if (
        w / h < 0.50
        and ink[h // 5 :].mean(0).max() > 0.84
        and max(corr[0], corr[3], corr[5], corr[8]) < 0.59
        and (w / h <= 0.34 or not white and ink[-h // 5 :].mean(1).mean() < 0.65)
    ):
        corr[1] = max(corr[1], 0.91)
    if white and column.max() < 0.48 and corr[0] > 0.46:
        corr[0] = max(corr[0], 0.89)
    elif column.max() > 0.58:
        corr[0] -= 0.16
    return corr


def parse(g, x, y, z, b):
    def one(c):
        row = split(g, x, c, z - y, b)
        if not row:
            return None
        ratings = [score_digit(ink) for ink in row]
        if min(r.max() for r in ratings) < 0.55:
            return None
        digit = [int(r.argmax()) for r in ratings]
        if len(digit) > 1 and not 1 <= digit[0] <= 3:
            return None
        score = sum(d * 10**i for i, d in enumerate(reversed(digit)))
        return score if score <= 30 else None

    upper = one(y)
    if upper is None:
        return None
    lower = one(z)
    if lower is None:
        return None
    return upper, lower
