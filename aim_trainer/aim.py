"""Aim assist: target selection and smooth pull for the in-sim crosshair.

The assist only moves the simulator's own virtual crosshair. It never moves
the operating-system mouse cursor and has no effect outside the window.
"""
from __future__ import annotations

import math
import time

from config import Settings
from detector import Track


class AimAssist:
    def __init__(self) -> None:
        self.locked_id: int | None = None
        self.target: Track | None = None
        self.aim_point: tuple[float, float] | None = None

    def reset(self) -> None:
        self.locked_id = None
        self.target = None
        self.aim_point = None

    # ------------------------------------------------------------------
    def bone_point(self, tr: Track, s: Settings) -> tuple[float, float]:
        d = tr.det
        if s.aim_bone == "Body" and d.has_body:
            x, y = d.chest
        elif s.aim_bone == "Neck" and d.has_body:
            x, y = d.neck
        else:
            x, y = d.head
        # Catch up for frames where the detector was skipped, plus optional lead.
        lead = time.perf_counter() - tr.last_seen
        if s.prediction:
            lead += s.prediction_ms / 1000.0
        x += tr.vx * lead
        y += tr.vy * lead
        return x, y

    def select(self, tracks: list[Track], crosshair, s: Settings) -> Track | None:
        cx, cy = crosshair
        candidates = []
        for tr in tracks:
            if tr.det.confidence < s.min_confidence:
                continue
            px, py = self.bone_point(tr, s)
            dist = math.hypot(px - cx, py - cy)
            limit = s.fov_radius * (1.25 if tr.id == self.locked_id else 1.0)
            if dist <= limit:
                candidates.append((tr, dist))
        if not candidates:
            self.locked_id = None
            return None

        mode = s.target_mode
        if mode == "Sticky lock" and self.locked_id is not None:
            for tr, _ in candidates:
                if tr.id == self.locked_id:
                    return tr
        if mode == "Nearest enemy":  # biggest on screen = closest in depth
            best = max(candidates, key=lambda c: (c[0].det.box[3], -c[1]))
        elif mode == "Lowest health":
            best = min(candidates, key=lambda c: (round(c[0].det.health, 2), c[1]))
        else:
            best = min(candidates, key=lambda c: c[1])
        self.locked_id = best[0].id
        return best[0]

    def update(self, tracks: list[Track], crosshair, s: Settings, dt: float,
               active: bool) -> tuple[float, float]:
        """Return the (dx, dy) pull to apply to the crosshair this frame."""
        self.target = self.select(tracks, crosshair, s) if s.assist_enabled else None
        self.aim_point = self.bone_point(self.target, s) if self.target else None
        if not (active and self.aim_point):
            return 0.0, 0.0

        dx = self.aim_point[0] - crosshair[0]
        dy = self.aim_point[1] - crosshair[1]
        dist = math.hypot(dx, dy)
        if dist < 0.5:
            return 0.0, 0.0
        # Frame-rate independent exponential smoothing...
        smooth = min(max(s.smoothness, 0.0), 0.98)
        alpha = 1.0 - smooth ** (dt * 60.0)
        step = dist * alpha
        # ...capped by the maximum aim speed.
        step = min(step, s.aim_speed * dt)
        return dx / dist * step, dy / dist * step
