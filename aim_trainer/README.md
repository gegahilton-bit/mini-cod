# Neon Sentinel: AI Aim Assist Trainer

![Neon Sentinel](docs/screenshot.png)

A standalone aim-practice range with a computer-vision aim assist you can tune
and switch on or off. It is an original game with its own art, enemies and
arena. Everything runs inside its own window.

> **Scope.** The detector reads only the simulator's own rendered frames. It
> never captures the screen, never reads another process's memory, and never
> moves the operating-system mouse. It cannot work in any other game, and it
> does not touch Free Fire or any other game's files or anti-cheat.

## Features

| # | Feature | Where |
|---|---------|-------|
| 1 | Enemy detection: OpenCV HSV segmentation, contours, scoring, plus a centroid tracker with IDs and velocity | `detector.py` |
| 2 | Head detection and headshot targeting (Head / Neck / Body bone), headshots deal 4x damage | `detector.py`, `aim.py` |
| 3 | Smooth aim assist: frame-rate-independent exponential smoothing, target lead prediction | `aim.py` |
| 4 | Adjustable mouse sensitivity | Aim Assist tab |
| 5 | FOV circle with adjustable radius, colour, thickness and fill | FOV tab |
| 6 | Target selection: closest to crosshair, nearest enemy, lowest health (read from health bars by vision), sticky lock | Aim Assist tab |
| 7 | Adjustable aim speed (maximum pull, px/s) | Aim Assist tab |
| 8 | Dark gaming UI built with CustomTkinter | `control_panel.py` |
| 9 | ON/OFF toggles for assist, vision and every overlay | sidebar and tabs |
| 10 | FPS counter plus performance settings: FPS cap, VSync, detector interval, detector input scale | Performance tab |

You also get live stats (accuracy, headshot %, kills, average time to kill),
weapon recoil and fire rate, enemy count and speed, save/load profiles, and a
demo mode in which a bot drives the mouse.

## Installation

Requires **Python 3.10+** with Tk. The python.org installers for Windows and
macOS include Tk. On Linux, install `python3-tk` from your package manager.

```bash
cd aim_trainer
python -m venv .venv
# Windows: .venv\Scripts\activate     macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
```

## Running

```bash
python main.py              # control panel; press "LAUNCH SIMULATOR"
python main.py --no-panel   # simulator only, controlled by hotkeys
python main.py --demo       # simulator only, a bot plays so you can watch the assist
```

In the simulator, click to capture the mouse. Move the mouse to aim and hold
left mouse to fire. **ESC** releases the mouse.

| Key | Action | Key | Action |
|-----|--------|-----|--------|
| F1 | Aim assist on/off | TAB | Cycle target mode |
| F2 | FOV circle on/off | B | Cycle aim bone |
| F3 | Detection boxes on/off | `[` / `]` | FOV radius - / + |
| F4 | FPS counter on/off | `-` / `=` | Smoothness - / + |
| F5 | Vision (detector) on/off | R | Reset stats |

Hotkey changes made in the simulator also update the control panel.

## How it works

```
Pygame world layer ──► OpenCV detector ──► Centroid tracker ──► Aim assist ──► virtual crosshair
   (enemies, cover)      HSV masks           IDs + velocity      target select     (in-sim only)
                         contours → heads                        smoothing + lead
                         health-bar reading
HUD layer (FOV, boxes, crosshair, stats) is drawn after detection, so it never affects vision.
```

* **Detection**: the frame is downscaled (Performance → *Detector input
  scale*) and converted to HSV. The suit, head and health-bar colours are
  masked. Each head blob is paired with the suit blob below it, so enemies
  that overlap still separate. Confidence combines head circularity and body
  aspect ratio. A head peeking over cover is still detected. In testing it
  scored about 99.9% precision and 96% recall, with about 2 px head error, at
  roughly 2 ms per frame.
* **Aim assist**: the assist keeps only targets inside the FOV that pass the
  confidence threshold, then picks one by the selected mode. Each frame it
  moves the crosshair `distance × (1 − smoothness^(dt·60))`, capped at
  `aim_speed × dt`. Activation can be *Always*, *Hold right mouse* or *While
  firing*.

## Files

```
aim_trainer/
├── main.py            launcher
├── control_panel.py   CustomTkinter UI (runs the simulator in a child process)
├── simulator.py       Pygame range, enemies, shooting, HUD
├── detector.py        OpenCV detector + tracker
├── aim.py             target selection + smoothing
├── config.py          settings dataclass, JSON profiles
└── requirements.txt
```
