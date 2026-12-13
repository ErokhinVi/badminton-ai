"""Map image coordinates at each sample back to the user's calibration frame."""

import cv2
import numpy as np

UNIT = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])


def homography(corners):
    p = np.float32(corners)
    if (
        p.shape != (4, 2)
        or not np.isfinite(p).all()
        or not cv2.isContourConvex(p)
        or cv2.contourArea(p, oriented=True) < 0.01
    ):
        raise ValueError("Отметь четыре угла по часовой стрелке, начиная с дальнего левого")
    return cv2.getPerspectiveTransform(p, UNIT)


def project(matrix, xy):
    if matrix is None or xy is None:
        return None
    x, y, z = matrix @ [xy[0], xy[1], 1]
    if not np.isfinite(x + y + z) or abs(z) < 1e-6:
        return None
    return np.array([x / z, y / z])


class Camera:
    """Re-register to the marked image, with no accumulation of frame-to-frame error."""

    def __init__(self, frame, people):
        h, w = frame.shape[:2]
        self.size = (640, round(h * 640 / w))
        self.pixels = np.diag([*self.size, 1])
        self.normalized = np.linalg.inv(self.pixels)
        self.orb = cv2.ORB_create(nfeatures=750, fastThreshold=12)
        self.match = cv2.BFMatcher(cv2.NORM_HAMMING)
        self.reference, background = self._background(frame, people)
        self.points, self.desc = self._features(self.reference, background)
        self.recent = None
        self.age = 0
        anchors = cv2.goodFeaturesToTrack(self.reference, 170, 0.008, 14, mask=background)
        # Without a separate floor sample the ceiling and bleachers dominate the fit.
        background[: self.size[1] // 2] = 0
        self.lines = np.float32(np.argwhere(self._stripes(self.reference) & background)[:, ::-1])
        self.lines = self.lines[:: max(1, len(self.lines) // 500)]
        background[: round(0.54 * self.size[1])] = 0
        floor = cv2.goodFeaturesToTrack(self.reference, 80, 0.002, 14, mask=background)
        self.anchors = np.vstack((anchors, floor)) if anchors is not None and floor is not None else anchors

    def _background(self, frame, people):
        img = cv2.cvtColor(cv2.resize(frame, self.size), cv2.COLOR_BGR2GRAY)
        background = np.full(img.shape, 255, np.uint8)
        for person in people:
            x1, y1, x2, y2 = np.int32(person.box * (self.size * 2))
            cv2.rectangle(background, (x1 - 3, y1 - 3), (x2 + 3, y2 + 3), 0, -1)
        return img, background

    def _features(self, gray, background):
        keys, desc = self.orb.detectAndCompute(gray, background)
        return np.float32([key.pt for key in keys]), desc

    @staticmethod
    def _stripes(gray):
        bright = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, np.ones((9, 9), np.uint8))
        return (bright > 18).astype(np.uint8)

    def _refine(self, gray, background, initial, *, recent=False):
        """Track fixed landmarks from an approximate pose."""
        reference, anchors = self.reference, self.anchors
        if recent:
            reference, known, _ = self.recent
            anchors = cv2.goodFeaturesToTrack(reference, 200, 0.005, 14, mask=known)
        if anchors is None:
            return None
        w, h = self.size
        guess = cv2.perspectiveTransform(anchors, self.pixels @ np.linalg.inv(initial) @ self.normalized)
        live, ok, error = cv2.calcOpticalFlowPyrLK(
            reference,
            gray,
            anchors,
            guess.copy(),
            winSize=(17, 17) if recent else (19, 19),
            maxLevel=2,
            flags=cv2.OPTFLOW_USE_INITIAL_FLOW,
        )
        x, y = np.int32(live[:, 0]).T
        valid = (
            (ok[:, 0] == 1)
            & (error[:, 0] < 16)
            & (np.linalg.norm(live[:, 0] - guess[:, 0], axis=1) < 32)
            & (background[y.clip(0, h - 1), x.clip(0, w - 1)] > 0)
        )
        src, dst = live[valid, 0], anchors[valid, 0]
        if len(src) < 12:
            return None
        matrix, mask = cv2.findHomography(src, dst, cv2.RANSAC, 2 if recent else 3)
        # A partial side view has fewer shared landmarks. Only relax the
        # inlier test if the floor can independently validate the result.
        partial = not recent and len(self.lines) >= 80
        required = max(18 if recent else 10, (0.4 if partial else 0.6) * len(src))
        if matrix is None or mask.sum() < required:
            return None
        support = dst[mask[:, 0] > 0]
        extent = np.ptp(support, axis=0) / [w, h]
        if np.any(extent < ([0.25, 0.16] if partial else [0.4, 0.35])):
            return None
        transform = self.normalized @ matrix @ self.pixels
        edges = cv2.perspectiveTransform(UNIT[None], transform)[0]
        original = cv2.perspectiveTransform(UNIT[None], initial)[0]
        if (
            not cv2.isContourConvex(edges)
            or np.max(np.abs(edges - original)) > 0.3
            or np.max(np.abs(edges - UNIT)) > (0.15 if recent else 0.55)
        ):
            return None
        return transform

    def _support(self, distance, background, transform):
        """Check floor paint, independent of the ORB matches on walls and lights."""
        if transform is None:
            return 0.0
        w, h = self.size
        inv = self.pixels @ np.linalg.inv(transform) @ self.normalized
        u, v = cv2.perspectiveTransform(self.lines[None], inv)[0].round().astype(int).T
        x, y = u.clip(0, w - 1), v.clip(0, h - 1)
        good = (x == u) & (y == v) & (background[y, x] > 0)
        if good.sum() < 40 or np.ptp(x[good]) < w * 0.25:
            return 0.0
        return np.maximum(0, 1 - distance[y[good], x[good]] / 6).mean()

    def _coarse(self, gray, background):
        pts, desc = self._features(gray, background)
        if desc is None:
            return None
        matches = [a for a, b in self.match.knnMatch(desc, self.desc, k=2) if a.distance < 0.77 * b.distance]
        if len(matches) < 10:
            return None
        source = pts[[m.queryIdx for m in matches]]
        target = self.points[[m.trainIdx for m in matches]]
        affine, mask = cv2.estimateAffinePartial2D(source, target, ransacReprojThreshold=3)
        if affine is None or mask.sum() < max(10, 0.40 * len(matches)):
            return None
        support = source[mask.reshape(-1) == 1]
        if np.ptp(support[:, 0]) < self.size[0] * 0.23:
            return None
        if not (0.78 < affine[0, 0] < 1.22 and abs(affine[0, 1]) < 0.25):
            return None
        transform = self.normalized @ np.vstack([affine, [0, 0, 1]]) @ self.pixels
        if np.max(np.abs(transform[:2, 2])) > 0.30:
            return None
        return transform

    def _register(self, gray, background, distance):
        # The previous pose is only a starting point for optical flow. Each
        # output is re-estimated against the fixed reference and re-validated.
        if self.recent is not None:
            tracked = self._refine(gray, background, self.recent[2])
            if self._support(distance, background, tracked) >= 0.60:
                return tracked

        # Reacquire after a pan or cut. An affine transform supported mainly
        # by the ceiling can displace feet by several metres on a side view.
        coarse = self._coarse(gray, background)
        if coarse is None:
            return None
        refined = self._refine(gray, background, coarse)
        best, score = coarse, self._support(distance, background, coarse)
        if refined is not None:
            fit = self._support(distance, background, refined)
            if fit > score:
                best, score = refined, fit
            if score < 0.60:
                retry = self._refine(gray, background, refined)
                fit = self._support(distance, background, retry)
                if fit > score:
                    best, score = retry, fit
        return best if score >= 0.54 else None

    def align(self, frame, people):
        if self.desc is None or len(self.desc) < 10:
            return None
        gray, background = self._background(frame, people)
        if len(self.lines) < 80:
            coarse = self._coarse(gray, background)
            return self._refine(gray, background, coarse) if coarse is not None else None

        distance = cv2.distanceTransform(1 - self._stripes(gray), cv2.DIST_L2, 3)
        direct = self._register(gray, background, distance)
        if direct is not None:
            self.recent = (gray, background, direct)
            self.age = 0
            return direct
        # A nearby frame may still share enough static features during a pan.
        # Only a direct registration can refresh this anchor, so neither drift
        # nor an old pose is carried forward through an extended occlusion.
        if self.recent is None or self.age >= 20:
            self.recent = None
            return None
        self.age += 1
        motion = self._refine(gray, background, np.eye(3), recent=True)
        if motion is None:
            return None
        recovered = self.recent[2] @ motion
        if self._support(distance, background, recovered) < 0.40:
            return None
        return recovered
