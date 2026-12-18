"""Settings shared by the simulator and the control panel.

Everything is a plain dataclass so it can be pickled across processes and
saved to / loaded from a JSON profile.
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, fields
from pathlib import Path

TARGET_MODES = ["Closest to crosshair", "Nearest enemy", "Lowest health", "Sticky lock"]
AIM_BONES = ["Head", "Neck", "Body"]
ACTIVATION_MODES = ["Always", "Hold right mouse", "While firing"]
FPS_CAPS = [30, 60, 120, 144, 240, 0]  # 0 = unlimited

PROFILE_DIR = Path(__file__).resolve().parent / "profiles"


@dataclass
class Settings:
    # --- Aim assist -------------------------------------------------------
    assist_enabled: bool = True
    activation: str = "Always"
    sensitivity: float = 1.0          # multiplier on the player's own mouse input
    smoothness: float = 0.75          # 0 = instant snap, 0.98 = very soft pull
    aim_speed: float = 1400.0         # max pull speed of the assist, px/s
    aim_bone: str = "Head"
    target_mode: str = "Closest to crosshair"
    prediction: bool = True
    prediction_ms: float = 60.0       # lead time for moving targets

    # --- Detection --------------------------------------------------------
    detection_enabled: bool = True
    min_confidence: float = 0.45
    show_boxes: bool = True
    show_head_markers: bool = True
    show_target_line: bool = True

    # --- FOV circle -------------------------------------------------------
    show_fov: bool = True
    fov_radius: int = 180
    fov_color: str = "#00e5ff"
    fov_thickness: int = 2
    fov_fill_alpha: int = 18          # 0..120 translucent fill

    # --- Performance ------------------------------------------------------
    fps_cap: int = 144
    show_fps: bool = True
    detection_interval: int = 1       # run the detector every N frames
    detection_scale: float = 0.5      # downscale factor for the detector input
    vsync: bool = False

    # --- Practice range ---------------------------------------------------
    enemy_count: int = 5
    enemy_speed: float = 1.0
    recoil: float = 4.0
    fire_rate: float = 9.0            # shots per second while holding fire
    show_health_bars: bool = True

    # ---------------------------------------------------------------------
    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> "Settings":
        s = cls()
        s.update(data)
        return s

    def update(self, data: dict) -> None:
        """Apply known keys from ``data``, coercing to the field's type."""
        for f in fields(self):
            if f.name not in data:
                continue
            current = getattr(self, f.name)
            value = data[f.name]
            try:
                if isinstance(current, bool):
                    value = bool(value)
                elif isinstance(current, int):
                    value = int(round(float(value)))
                elif isinstance(current, float):
                    value = float(value)
                else:
                    value = str(value)
            except (TypeError, ValueError):
                continue
            setattr(self, f.name, value)

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(self.to_dict(), indent=2))

    @classmethod
    def load(cls, path: Path) -> "Settings":
        return cls.from_dict(json.loads(Path(path).read_text()))


def hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    if len(value) != 6:
        return (0, 229, 255)
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]
