"""Computer-vision enemy detection with OpenCV.

The detector looks only at the simulator's own rendered world layer, before
the HUD is drawn. It never captures the screen and never reads another
program's memory. It finds enemies the way a vision model would: from pixels.

Pipeline (per frame):
    RGB frame -> downscale -> HSV -> colour masks (suit / head / health bar)
    -> morphology -> contours -> head-centred association -> scored detections
A light centroid tracker then gives each enemy a stable ID and a velocity
estimate, which the aim assist uses for target locking and lead prediction.
"""
from __future__ import annotations

import itertools
import math
import time
from dataclasses import dataclass, field

import cv2
import numpy as np

# HSV ranges (OpenCV hue is 0..179). They match the palette in simulator.py.
SUIT_LO, SUIT_HI = np.array([0, 150, 90]), np.array([10, 255, 255])
HEAD_LO, HEAD_HI = np.array([18, 120, 150]), np.array([32, 255, 255])
BAR_LO, BAR_HI = np.array([50, 120, 120]), np.array([80, 255, 255])

_KERNEL = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))


@dataclass
class Detection:
    head: tuple[float, float]           # head centre (screen px)
    head_r: float                       # head radius (screen px)
    box: tuple[float, float, float, float]  # x, y, w, h of the whole enemy
    confidence: float
    health: float = 1.0                 # 0..1, read from the health bar
    has_body: bool = True

    @property
    def neck(self) -> tuple[float, float]:
        return (self.head[0], self.head[1] + self.head_r * 1.3)

    @property
    def chest(self) -> tuple[float, float]:
        x, y, w, h = self.box
        return (self.head[0], self.head[1] + self.head_r + (y + h - self.head[1]) * 0.28)


@dataclass
class Track:
    id: int
    det: Detection
    vx: float = 0.0
    vy: float = 0.0
    last_seen: float = field(default_factory=time.perf_counter)
    age: int = 0

    def predicted(self, t: float) -> tuple[float, float]:
        return (self.det.head[0] + self.vx * t, self.det.head[1] + self.vy * t)


class EnemyDetector:
    def __init__(self) -> None:
        self.last_ms = 0.0

    # ------------------------------------------------------------------
    def detect(self, frame_rgb: np.ndarray, scale: float = 0.5) -> list[Detection]:
        t0 = time.perf_counter()
        scale = float(np.clip(scale, 0.2, 1.0))
        small = frame_rgb if scale >= 0.999 else cv2.resize(
            frame_rgb, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(small, cv2.COLOR_RGB2HSV)

        suit = cv2.morphologyEx(cv2.inRange(hsv, SUIT_LO, SUIT_HI), cv2.MORPH_CLOSE, _KERNEL)
        head = cv2.morphologyEx(cv2.inRange(hsv, HEAD_LO, HEAD_HI), cv2.MORPH_OPEN, _KERNEL)
        bar = cv2.inRange(hsv, BAR_LO, BAR_HI)

        bodies = []
        for c in cv2.findContours(suit, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
            if cv2.contourArea(c) < 12:
                continue
            bodies.append(cv2.boundingRect(c))

        heads = []
        for c in cv2.findContours(head, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
            area = cv2.contourArea(c)
            if area < 6:
                continue
            (cx, cy), r = cv2.minEnclosingCircle(c)
            perim = cv2.arcLength(c, True) or 1.0
            circularity = min(1.0, 4 * math.pi * area / (perim * perim))
            heads.append((cx, cy, r, circularity))

        inv = 1.0 / scale
        detections: list[Detection] = []
        used_bodies: dict[int, int] = {}
        for cx, cy, r, circ in heads:
            # Find the suit blob directly under this head.
            body_idx = None
            for i, (bx, by, bw, bh) in enumerate(bodies):
                if bx - r <= cx <= bx + bw + r and abs(by - (cy + r)) <= max(3.0, r * 0.9):
                    body_idx = i
                    break
            if body_idx is not None:
                used_bodies[body_idx] = used_bodies.get(body_idx, 0) + 1
                bx, by, bw, bh = bodies[body_idx]
                # Several heads on one merged blob: narrow the box around this head.
                if bw > r * 7:
                    bx, bw = cx - r * 2.4, r * 4.8
                box = (min(bx, cx - r), cy - r, max(bw, 2 * r), (by + bh) - (cy - r))
                aspect = box[3] / max(box[2], 1)
                aspect_score = max(0.0, 1.0 - abs(aspect - 2.6) / 2.6)
                conf = 0.45 * circ + 0.25 * aspect_score + 0.30
            else:  # head peeking over cover
                box = (cx - r, cy - r, 2 * r, 2 * r)
                conf = 0.55 * circ + 0.05

            health = self._read_health(bar, cx, cy, r)
            detections.append(Detection(
                head=(cx * inv, cy * inv), head_r=r * inv,
                box=tuple(v * inv for v in box),  # type: ignore[arg-type]
                confidence=float(np.clip(conf, 0.0, 1.0)), health=health,
                has_body=body_idx is not None))

        self.last_ms = (time.perf_counter() - t0) * 1000.0
        return detections

    @staticmethod
    def _read_health(bar: np.ndarray, cx: float, cy: float, r: float) -> float:
        """Estimate remaining health from the green bar above the head."""
        h, w = bar.shape
        half = r * 1.45
        x0, x1 = int(max(0, cx - half)), int(min(w, cx + half + 1))
        y0, y1 = int(max(0, cy - r * 3.2)), int(max(0, cy - r))
        if x1 <= x0 or y1 <= y0:
            return 1.0
        cols = np.count_nonzero(bar[y0:y1, x0:x1], axis=0)
        if not cols.any():
            return 1.0  # bar hidden or not drawn
        return float(np.clip(np.count_nonzero(cols) / max(1.0, 2 * half), 0.0, 1.0))


class CentroidTracker:
    """Gives detections stable IDs and a smoothed velocity (px/s)."""

    def __init__(self, max_jump: float = 120.0, ttl: float = 0.25) -> None:
        self.tracks: dict[int, Track] = {}
        self.max_jump = max_jump
        self.ttl = ttl
        self._ids = itertools.count(1)

    def update(self, detections: list[Detection]) -> list[Track]:
        now = time.perf_counter()
        unmatched = set(self.tracks)
        pairs = []
        for di, d in enumerate(detections):
            for tid in self.tracks:
                tr = self.tracks[tid]
                dist = math.dist(d.head, tr.predicted(now - tr.last_seen))
                if dist < self.max_jump:
                    pairs.append((dist, di, tid))
        pairs.sort()
        taken_d: set[int] = set()
        for dist, di, tid in pairs:
            if di in taken_d or tid not in unmatched:
                continue
            taken_d.add(di)
            unmatched.discard(tid)
            tr = self.tracks[tid]
            dt = max(1e-3, now - tr.last_seen)
            d = detections[di]
            nvx = (d.head[0] - tr.det.head[0]) / dt
            nvy = (d.head[1] - tr.det.head[1]) / dt
            tr.vx = tr.vx * 0.6 + nvx * 0.4
            tr.vy = tr.vy * 0.6 + nvy * 0.4
            tr.det, tr.last_seen, tr.age = d, now, tr.age + 1

        for di, d in enumerate(detections):
            if di not in taken_d:
                tid = next(self._ids)
                self.tracks[tid] = Track(tid, d, last_seen=now)

        for tid in list(unmatched):
            if now - self.tracks[tid].last_seen > self.ttl:
                del self.tracks[tid]
        return [t for t in self.tracks.values() if t.last_seen == now]

    def clear(self) -> None:
        self.tracks.clear()
