"""Neon Sentinel - a standalone aim-practice range built with Pygame.

Run on its own:      python simulator.py
Demo (bot player):   python simulator.py --demo
Normally it is started by the control panel (main.py), which streams settings
to it over a multiprocessing queue.

Hotkeys
    F1 assist on/off      F2 FOV circle       F3 boxes        F4 FPS counter
    F5 detection on/off   TAB target mode     B aim bone      [ / ] FOV size
    - / = smoothness      R reset stats       ESC pause / release mouse
"""
from __future__ import annotations

import argparse
import math
import os
import queue
import random
import time
from dataclasses import dataclass

import numpy as np
import pygame

from aim import AimAssist
from config import AIM_BONES, TARGET_MODES, Settings, hex_to_rgb
from detector import CentroidTracker, EnemyDetector

W, H = 1280, 720
HORIZON = 300
Z_MIN, Z_MAX = 0.42, 1.05

# World palette. The detector's HSV ranges in detector.py are tuned to these,
# so nothing else in the world layer uses red-orange, yellow or bright green.
SUIT = (230, 60, 35)
SUIT_DARK = (175, 42, 26)
HEAD = (255, 205, 50)
BAR_FILL = (60, 230, 90)
BAR_BACK = (35, 35, 42)
GUN = (52, 56, 70)
CORPSE = (95, 95, 105)
COVER = (58, 68, 92)
COVER_EDGE = (88, 104, 140)

# HUD palette (drawn after detection, so any colour is fine here).
WHITE = (240, 244, 255)
DIM = (140, 150, 175)
ACCENT = (0, 229, 255)
GOOD = (60, 235, 140)
BAD = (255, 70, 90)
WARN = (255, 190, 60)
PANEL_BG = (10, 12, 22, 170)


def foot_y(z: float) -> float:
    return HORIZON + 40 + (z - Z_MIN) / (Z_MAX - Z_MIN) * (H - 60 - HORIZON - 40)


# ----------------------------------------------------------------------------
# World objects
# ----------------------------------------------------------------------------
@dataclass
class Cover:
    x: float
    z: float
    w: float  # in world units (scaled by z)
    h: float

    def rect(self) -> pygame.Rect:
        fy = foot_y(self.z)
        w, h = self.w * 260 * self.z, self.h * 260 * self.z
        return pygame.Rect(int(self.x - w / 2), int(fy - h), int(w), int(h))

    def draw(self, surf: pygame.Surface) -> None:
        r = self.rect()
        pygame.draw.rect(surf, COVER, r, border_radius=4)
        pygame.draw.rect(surf, COVER_EDGE, r, 2, border_radius=4)
        pygame.draw.line(surf, COVER_EDGE, r.topleft, r.bottomright, 2)
        pygame.draw.line(surf, COVER_EDGE, r.topright, r.bottomleft, 2)


class Enemy:
    _uid = 0

    def __init__(self, rng: random.Random, covers: list[Cover]) -> None:
        self.rng = rng
        self.covers = covers
        self.spawn()

    def spawn(self) -> None:
        Enemy._uid += 1
        self.uid = Enemy._uid
        r = self.rng
        self.z = r.uniform(Z_MIN, Z_MAX - 0.08)
        self.x = r.uniform(80, W - 80)
        self.vx = r.choice((-1, 1)) * r.uniform(70, 210)
        self.vz = 0.0
        self.health = 100.0
        self.alive = True
        self.dead_t = 0.0
        self.crouch = 0.0
        self.crouch_target = 0.0
        self.turn_t = r.uniform(0.4, 1.8)
        self.spawned_at = time.perf_counter()
        self.flash = 0.0
        self._geo = None

    # Geometry ----------------------------------------------------------
    def geometry(self):
        if self._geo is not None:
            return self._geo
        u = 260 * self.z
        fy = foot_y(self.z)
        leg = u * (0.45 - 0.2 * self.crouch)
        hip = fy - leg
        torso_h = u * 0.36
        top = hip - torso_h
        hr = u * 0.08
        hx, hy = self.x, top - hr * 0.95
        tw = u * 0.24
        torso = pygame.Rect(int(self.x - tw / 2), int(top), int(tw), int(torso_h + 2))
        lw = u * 0.09
        legs = [pygame.Rect(int(self.x - tw / 2 + 1), int(hip), int(lw), int(leg)),
                pygame.Rect(int(self.x + tw / 2 - lw - 1), int(hip), int(lw), int(leg))]
        aw = u * 0.065
        arms = [pygame.Rect(int(self.x - tw / 2 - aw + 1), int(top + 2), int(aw), int(torso_h * 0.7)),
                pygame.Rect(int(self.x + tw / 2 - 1), int(top + 2), int(aw), int(torso_h * 0.7))]
        facing = 1 if self.vx >= 0 else -1
        gun = pygame.Rect(0, 0, int(u * 0.22), max(2, int(u * 0.035)))
        gun.center = (int(self.x + facing * tw * 0.55), int(top + torso_h * 0.45))
        self._geo = dict(u=u, head=(hx, hy, hr), torso=torso, legs=legs, arms=arms, gun=gun)
        return self._geo

    def hit_test(self, px: float, py: float) -> str | None:
        if not self.alive:
            return None
        g = self.geometry()
        hx, hy, hr = g["head"]
        if (px - hx) ** 2 + (py - hy) ** 2 <= hr * hr:
            return "head"
        for rect in [g["torso"], *g["legs"], *g["arms"]]:
            if rect.collidepoint(px, py):
                return "body"
        return None

    # Simulation ----------------------------------------------------------
    def update(self, dt: float, speed: float) -> None:
        self._geo = None
        if not self.alive:
            self.dead_t += dt
            if self.dead_t > 1.1:
                self.spawn()
            return
        r = self.rng
        self.flash = max(0.0, self.flash - dt)
        self.turn_t -= dt
        if self.turn_t <= 0:
            self.turn_t = r.uniform(0.35, 1.9)
            self.vx = r.choice((-1, 1)) * r.uniform(60, 230)
            self.vz = r.uniform(-0.12, 0.12) if r.random() < 0.35 else 0.0
            self.crouch_target = 1.0 if r.random() < 0.2 else 0.0
        self.x += self.vx * speed * self.z * dt
        self.z = min(Z_MAX - 0.05, max(Z_MIN, self.z + self.vz * speed * dt))
        if self.x < 60 or self.x > W - 60:
            self.vx = -self.vx
            self.x = min(W - 60, max(60, self.x))
        self.crouch += (self.crouch_target - self.crouch) * min(1.0, dt * 8)

    def draw(self, surf: pygame.Surface, show_bar: bool) -> None:
        g = self.geometry()
        hx, hy, hr = g["head"]
        if not self.alive:  # grey, fading corpse; the detector ignores grey
            k = max(0.0, 1.0 - self.dead_t / 1.1)
            c = tuple(int(v * (0.4 + 0.6 * k)) for v in CORPSE)
            fy = foot_y(self.z)
            pygame.draw.ellipse(surf, c, (self.x - g["u"] * 0.3, fy - g["u"] * 0.08,
                                          g["u"] * 0.6, g["u"] * 0.1))
            return
        suit = (255, 255, 255) if self.flash > 0 else SUIT
        for leg in g["legs"]:
            pygame.draw.rect(surf, SUIT_DARK, leg)
        pygame.draw.rect(surf, suit, g["torso"], border_radius=max(1, int(hr * 0.4)))
        for arm in g["arms"]:
            pygame.draw.rect(surf, SUIT_DARK, arm)
        pygame.draw.rect(surf, GUN, g["gun"])
        pygame.draw.circle(surf, HEAD, (int(hx), int(hy)), max(2, int(hr)))
        if show_bar:
            bw, bh = hr * 2.6, max(3, int(hr * 0.35))
            bx, by = hx - bw / 2, hy - hr * 1.6 - bh
            pygame.draw.rect(surf, BAR_BACK, (bx, by, bw, bh))
            pygame.draw.rect(surf, BAR_FILL, (bx, by, bw * self.health / 100.0, bh))


# ----------------------------------------------------------------------------
# HUD effects
# ----------------------------------------------------------------------------
@dataclass
class Popup:
    text: str
    x: float
    y: float
    color: tuple
    life: float = 0.8
    t: float = 0.0


@dataclass
class Particle:
    x: float
    y: float
    vx: float
    vy: float
    color: tuple
    life: float
    t: float = 0.0


# ----------------------------------------------------------------------------
# Simulator
# ----------------------------------------------------------------------------
class Simulator:
    def __init__(self, settings: Settings | None = None, inbox=None, outbox=None,
                 demo: bool = False, seed: int | None = None) -> None:
        self.s = settings or Settings()
        self.inbox, self.outbox = inbox, outbox
        self.demo = demo
        self.rng = random.Random(seed)

        pygame.init()
        pygame.display.set_caption("Neon Sentinel - AI Aim Assist Trainer")
        try:
            self.screen = pygame.display.set_mode((W, H), pygame.SCALED, vsync=int(self.s.vsync))
        except pygame.error:
            self.screen = pygame.display.set_mode((W, H))
        self.world = pygame.Surface((W, H)).convert()
        self.overlay = pygame.Surface((W, H), pygame.SRCALPHA)
        self.clock = pygame.time.Clock()
        self.font = self._font(16)
        self.font_small = self._font(13)
        self.font_big = self._font(30, bold=True)

        self.background = self._build_background()
        self.covers = [Cover(260, 0.62, 0.55, 0.32), Cover(700, 0.78, 0.7, 0.30),
                       Cover(1040, 0.55, 0.5, 0.36), Cover(470, 0.95, 0.45, 0.26)]
        self.enemies: list[Enemy] = []
        self._sync_enemy_count()

        self.detector = EnemyDetector()
        self.tracker = CentroidTracker()
        self.assist = AimAssist()
        self.tracks = []

        self.crosshair = [W / 2, H / 2 + 40]
        self.captured = False
        self.paused = not demo
        self.running = True
        self.frame = 0
        self.fire_cd = 0.0
        self.firing = False
        self.rmb = False
        self.muzzle = 0.0
        self.popups: list[Popup] = []
        self.particles: list[Particle] = []
        self.killfeed: list[tuple[str, float]] = []
        self.last_stats_send = 0.0
        self.bot_target = None
        self.bot_err = (0.0, 0.0)
        self.bot_t = 0.0
        self.reset_stats()

    # ------------------------------------------------------------------
    @staticmethod
    def _font(size: int, bold: bool = False) -> pygame.font.Font:
        try:
            return pygame.font.SysFont("consolas,menlo,dejavusansmono,couriernew", size, bold=bold)
        except Exception:
            return pygame.font.Font(None, size + 4)

    def _build_background(self) -> pygame.Surface:
        bg = pygame.Surface((W, H)).convert()
        for y in range(HORIZON):  # night sky gradient: navy -> violet
            t = y / HORIZON
            bg.fill((int(12 + 30 * t), int(14 + 10 * t), int(40 + 50 * t)), (0, y, W, 1))
        rng = random.Random(7)
        for _ in range(90):
            bg.set_at((rng.randrange(W), rng.randrange(HORIZON - 80)), (150, 160, 200))
        x = 0
        while x < W:  # distant skyline
            bw, bh = rng.randint(40, 110), rng.randint(40, 150)
            pygame.draw.rect(bg, (22, 24, 52), (x, HORIZON - bh, bw, bh))
            for wy in range(HORIZON - bh + 8, HORIZON - 6, 14):
                for wx in range(x + 6, x + bw - 6, 12):
                    if rng.random() < 0.25:
                        bg.fill((70, 110, 170), (wx, wy, 4, 5))
            x += bw + rng.randint(2, 14)
        for y in range(HORIZON, H):  # floor gradient
            t = (y - HORIZON) / (H - HORIZON)
            bg.fill((int(16 + 10 * t), int(18 + 14 * t), int(34 + 22 * t)), (0, y, W, 1))
        vx = W / 2
        for i in range(-14, 15):  # perspective grid
            pygame.draw.line(bg, (34, 70, 96), (vx + i * 18, HORIZON), (vx + i * 160, H), 1)
        z = Z_MIN
        while z < Z_MAX + 0.1:
            y = foot_y(z)
            pygame.draw.line(bg, (34, 70, 96), (0, y), (W, y), 1)
            z += 0.07
        pygame.draw.line(bg, (90, 80, 200), (0, HORIZON), (W, HORIZON), 2)
        return bg

    def reset_stats(self) -> None:
        self.shots = self.hits = self.headshots = self.kills = 0
        self.ttk: list[float] = []
        self.start_time = time.perf_counter()

    def _sync_enemy_count(self) -> None:
        n = max(1, min(12, self.s.enemy_count))
        while len(self.enemies) < n:
            self.enemies.append(Enemy(self.rng, self.covers))
        del self.enemies[n:]

    # Messaging ----------------------------------------------------------
    def _poll_inbox(self) -> None:
        if self.inbox is None:
            return
        while True:
            try:
                msg = self.inbox.get_nowait()
            except (queue.Empty, EOFError, OSError):
                return
            kind = msg.get("type")
            if kind == "settings":
                self.s.update(msg["data"])
                self._sync_enemy_count()
            elif kind == "reset_stats":
                self.reset_stats()
            elif kind == "quit":
                self.running = False

    def _send(self, msg: dict) -> None:
        if self.outbox is None:
            return
        try:
            self.outbox.put_nowait(msg)
        except Exception:
            pass

    def _settings_changed_locally(self) -> None:
        self._send({"type": "settings_changed", "data": self.s.to_dict()})

    # Input ----------------------------------------------------------------
    def _set_capture(self, on: bool) -> None:
        self.captured = on
        self.paused = not on and not self.demo
        pygame.event.set_grab(on)
        pygame.mouse.set_visible(not on)
        pygame.mouse.get_rel()  # flush accumulated motion

    def _handle_events(self) -> tuple[float, float]:
        mdx = mdy = 0.0
        s = self.s
        for e in pygame.event.get():
            if e.type == pygame.QUIT:
                self.running = False
            elif e.type == pygame.MOUSEMOTION and self.captured:
                mdx += e.rel[0]
                mdy += e.rel[1]
            elif e.type == pygame.MOUSEBUTTONDOWN:
                if not self.captured and not self.demo:
                    self._set_capture(True)
                    continue
                if e.button == 1:
                    self.firing = True
                elif e.button == 3:
                    self.rmb = True
            elif e.type == pygame.MOUSEBUTTONUP:
                if e.button == 1:
                    self.firing = False
                elif e.button == 3:
                    self.rmb = False
            elif e.type == pygame.WINDOWFOCUSLOST and self.captured:
                self._set_capture(False)
                self.firing = self.rmb = False
            elif e.type == pygame.KEYDOWN:
                changed = True
                if e.key == pygame.K_ESCAPE:
                    self._set_capture(False)
                    self.firing = self.rmb = False
                    changed = False
                elif e.key == pygame.K_F1:
                    s.assist_enabled = not s.assist_enabled
                elif e.key == pygame.K_F2:
                    s.show_fov = not s.show_fov
                elif e.key == pygame.K_F3:
                    s.show_boxes = not s.show_boxes
                elif e.key == pygame.K_F4:
                    s.show_fps = not s.show_fps
                elif e.key == pygame.K_F5:
                    s.detection_enabled = not s.detection_enabled
                elif e.key == pygame.K_TAB:
                    s.target_mode = TARGET_MODES[(TARGET_MODES.index(s.target_mode) + 1) % len(TARGET_MODES)]
                elif e.key == pygame.K_b:
                    s.aim_bone = AIM_BONES[(AIM_BONES.index(s.aim_bone) + 1) % len(AIM_BONES)]
                elif e.key == pygame.K_LEFTBRACKET:
                    s.fov_radius = max(30, s.fov_radius - 15)
                elif e.key == pygame.K_RIGHTBRACKET:
                    s.fov_radius = min(500, s.fov_radius + 15)
                elif e.key == pygame.K_MINUS:
                    s.smoothness = round(max(0.0, s.smoothness - 0.05), 2)
                elif e.key == pygame.K_EQUALS:
                    s.smoothness = round(min(0.98, s.smoothness + 0.05), 2)
                elif e.key == pygame.K_r:
                    self.reset_stats()
                    changed = False
                else:
                    changed = False
                if changed:
                    self._settings_changed_locally()
        return mdx * self.s.sensitivity, mdy * self.s.sensitivity

    def _bot_input(self, dt: float) -> tuple[float, float]:
        """Imprecise stand-in 'hand' for --demo: drifts toward enemies with error."""
        self.bot_t -= dt
        alive = [e for e in self.enemies if e.alive]
        if not alive:
            self.firing = False
            return 0.0, 0.0
        if self.bot_target not in alive or self.bot_t <= 0:
            self.bot_target = self.rng.choice(alive)
            self.bot_err = (self.rng.uniform(-60, 60), self.rng.uniform(-30, 70))
            self.bot_t = self.rng.uniform(1.2, 2.6)
        hx, hy, _ = self.bot_target.geometry()["head"]
        tx, ty = hx + self.bot_err[0], hy + self.bot_err[1]
        dx, dy = tx - self.crosshair[0], ty - self.crosshair[1]
        d = math.hypot(dx, dy) or 1.0
        self.firing = d < 90
        self.rmb = True
        if d < 30:  # close enough: the 'hand' rests and lets the assist fine-tune
            return 0.0, 0.0
        step = min(d, 650 * dt)
        return dx / d * step, dy / d * step

    # Game logic -------------------------------------------------------------
    def _shoot(self) -> None:
        s = self.s
        self.shots += 1
        self.muzzle = 0.05
        px, py = self.crosshair
        objects = [(c.z, c) for c in self.covers] + [(e.z, e) for e in self.enemies if e.alive]
        objects.sort(key=lambda o: -o[0])  # nearest first
        result = None
        for _, obj in objects:
            if isinstance(obj, Cover):
                if obj.rect().collidepoint(px, py):
                    result = ("cover", obj)
                    break
            else:
                part = obj.hit_test(px, py)
                if part:
                    result = (part, obj)
                    break
        if result is None:
            pass
        elif result[0] == "cover":
            self._burst(px, py, (150, 170, 210), 6)
        else:
            part, enemy = result
            self.hits += 1
            dmg = 100 if part == "head" else 25
            if part == "head":
                self.headshots += 1
            enemy.health -= dmg
            enemy.flash = 0.06
            self._burst(px, py, (120, 220, 255) if part == "head" else WHITE, 10)
            self.popups.append(Popup(str(dmg), px + 12, py - 18, WARN if part == "head" else WHITE))
            if enemy.health <= 0:
                enemy.alive = False
                enemy.health = 0
                self.kills += 1
                self.ttk.append(time.perf_counter() - enemy.spawned_at)
                label = "HEADSHOT" if part == "head" else "ELIMINATED"
                self.popups.append(Popup(label, W / 2, H / 2 - 120, BAD if part == "head" else WHITE, 1.0))
                self.killfeed.append((f"{label.title()}  drone #{enemy.uid}", time.perf_counter()))
                self.killfeed = self.killfeed[-5:]
        # Recoil: the crosshair kicks up; the player (or assist) must pull down.
        self.crosshair[1] -= s.recoil * self.rng.uniform(0.7, 1.3)
        self.crosshair[0] += s.recoil * self.rng.uniform(-0.35, 0.35)

    def _burst(self, x, y, color, n) -> None:
        for _ in range(n):
            a = self.rng.uniform(0, math.tau)
            sp = self.rng.uniform(60, 260)
            self.particles.append(Particle(x, y, math.cos(a) * sp, math.sin(a) * sp, color,
                                           self.rng.uniform(0.15, 0.4)))

    # Rendering --------------------------------------------------------------
    def _draw_world(self) -> None:
        self.world.blit(self.background, (0, 0))
        items = [(c.z, 0, c) for c in self.covers] + [(e.z, 1, e) for e in self.enemies]
        for _, kind, obj in sorted(items, key=lambda t: (t[0], t[1])):
            if kind == 0:
                obj.draw(self.world)
            else:
                obj.draw(self.world, self.s.show_health_bars)

    def _run_detection(self) -> None:
        s = self.s
        if not s.detection_enabled:
            self.tracks = []
            self.tracker.clear()
            return
        if self.frame % max(1, s.detection_interval) != 0:
            return
        raw = pygame.image.tobytes(self.world, "RGB")
        frame = np.frombuffer(raw, dtype=np.uint8).reshape(H, W, 3)
        dets = self.detector.detect(frame, s.detection_scale)
        self.tracks = self.tracker.update(dets)

    def _text(self, surf, text, pos, color=WHITE, font=None, center=False) -> pygame.Rect:
        img = (font or self.font).render(text, True, color)
        r = img.get_rect()
        if center:
            r.center = pos
        else:
            r.topleft = pos
        surf.blit(img, r)
        return r

    def _panel(self, rect) -> None:
        pygame.draw.rect(self.overlay, PANEL_BG, rect, border_radius=8)
        pygame.draw.rect(self.overlay, (0, 229, 255, 60), rect, 1, border_radius=8)

    def _draw_hud(self, dt: float) -> None:
        s = self.s
        ov = self.overlay
        ov.fill((0, 0, 0, 0))
        cx, cy = self.crosshair
        now = time.perf_counter()

        # FOV circle
        if s.show_fov:
            col = hex_to_rgb(s.fov_color)
            if s.fov_fill_alpha > 0:
                pygame.draw.circle(ov, (*col, s.fov_fill_alpha), (int(cx), int(cy)), s.fov_radius)
            pygame.draw.circle(ov, (*col, 200), (int(cx), int(cy)), s.fov_radius, max(1, s.fov_thickness))

        # Detection boxes and head markers
        target = self.assist.target
        for tr in self.tracks:
            d = tr.det
            el = now - tr.last_seen
            ox, oy = tr.vx * el, tr.vy * el
            x, y, w, h = d.box
            x, y = x + ox, y + oy
            ok = d.confidence >= s.min_confidence
            col = (GOOD if d.confidence > 0.75 else WARN) if ok else DIM
            if tr is target:
                col = BAD
            if s.show_boxes:
                L = max(6, int(min(w, h) * 0.25))
                for (px, py, sx, sy) in ((x, y, 1, 1), (x + w, y, -1, 1), (x, y + h, 1, -1), (x + w, y + h, -1, -1)):
                    pygame.draw.line(ov, col, (px, py), (px + sx * L, py), 2)
                    pygame.draw.line(ov, col, (px, py), (px, py + sy * L), 2)
                label = f"#{tr.id} {d.confidence * 100:.0f}% HP{d.health * 100:.0f}"
                self._text(ov, label, (x, y + h + 3), col, self.font_small)
            if s.show_head_markers:
                pygame.draw.circle(ov, col, (int(d.head[0] + ox), int(d.head[1] + oy)),
                                   int(d.head_r + 4), 1)

        ap = self.assist.aim_point
        if ap and s.show_target_line:
            pygame.draw.line(ov, (*BAD, 200), (cx, cy), ap, 1)
            pygame.draw.circle(ov, BAD, (int(ap[0]), int(ap[1])), 3)
            self._text(ov, "LOCK", (ap[0] + 8, ap[1] - 22), BAD, self.font_small)

        # Particles and popups
        for p in self.particles:
            p.t += dt
            p.x += p.vx * dt
            p.y += p.vy * dt
            a = max(0, 255 - int(255 * p.t / p.life))
            pygame.draw.circle(ov, (*p.color, a), (int(p.x), int(p.y)), 2)
        self.particles = [p for p in self.particles if p.t < p.life]
        for p in self.popups:
            p.t += dt
            a = max(0, 255 - int(255 * p.t / p.life))
            img = (self.font_big if p.text.isalpha() else self.font).render(p.text, True, p.color)
            img.set_alpha(a)
            ov.blit(img, img.get_rect(center=(p.x, p.y - 30 * p.t)))
        self.popups = [p for p in self.popups if p.t < p.life]

        # Crosshair
        over = any(e.hit_test(cx, cy) == "head" for e in self.enemies)
        cc = BAD if over else WHITE
        gap = 5 + (4 if self.muzzle > 0 else 0)
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            pygame.draw.line(ov, cc, (cx + dx * gap, cy + dy * gap), (cx + dx * (gap + 9), cy + dy * (gap + 9)), 2)
        pygame.draw.circle(ov, cc, (int(cx), int(cy)), 1)
        if self.muzzle > 0:
            pygame.draw.circle(ov, (255, 255, 255, 90), (int(cx), int(cy)), 14, 2)

        # Performance panel
        if s.show_fps:
            fps = self.clock.get_fps()
            self._panel((12, 12, 238, 104))
            fcol = GOOD if fps >= 55 else WARN if fps >= 30 else BAD
            self._text(ov, f"FPS  {fps:6.1f}", (24, 20), fcol, self.font_big)
            cap = "unlimited" if s.fps_cap == 0 else str(s.fps_cap)
            self._text(ov, f"frame {dt * 1000:5.1f} ms   cap {cap}", (24, 58), DIM, self.font_small)
            self._text(ov, f"detect {self.detector.last_ms:4.1f} ms  @{s.detection_scale:.2f}x /{s.detection_interval}f",
                       (24, 76), DIM, self.font_small)
            self._text(ov, f"targets {len(self.tracks)}", (24, 94), DIM, self.font_small)

        # Status panel
        self._panel((W - 262, 12, 250, 122))
        on = s.assist_enabled
        badge = pygame.Rect(W - 250, 22, 112, 26)
        pygame.draw.rect(ov, GOOD if on else BAD, badge, border_radius=13)
        self._text(ov, "ASSIST ON" if on else "ASSIST OFF", badge.center, (10, 12, 22), self.font, center=True)
        det_badge = pygame.Rect(W - 130, 22, 108, 26)
        pygame.draw.rect(ov, ACCENT if s.detection_enabled else DIM, det_badge, border_radius=13)
        self._text(ov, "VISION ON" if s.detection_enabled else "VISION OFF", det_badge.center,
                   (10, 12, 22), self.font, center=True)
        self._text(ov, f"mode  {s.target_mode}", (W - 250, 58), WHITE, self.font_small)
        self._text(ov, f"bone  {s.aim_bone}   act {s.activation}", (W - 250, 76), WHITE, self.font_small)
        self._text(ov, f"smooth {s.smoothness:.2f}  speed {s.aim_speed:.0f}", (W - 250, 94), WHITE, self.font_small)
        self._text(ov, f"sens {s.sensitivity:.2f}  fov {s.fov_radius}px", (W - 250, 112), WHITE, self.font_small)

        # Kill feed
        y = 146
        for text, t in self.killfeed:
            if now - t < 5:
                self._text(ov, text, (W - 250, y), WARN, self.font_small)
                y += 18

        # Stats bar
        acc = self.hits / self.shots * 100 if self.shots else 0.0
        hs = self.headshots / self.hits * 100 if self.hits else 0.0
        ttk = sum(self.ttk[-20:]) / len(self.ttk[-20:]) if self.ttk else 0.0
        self._panel((W / 2 - 330, H - 46, 660, 34))
        self._text(ov, f"KILLS {self.kills}    ACC {acc:4.1f}%    HS {hs:4.1f}%    SHOTS {self.shots}    "
                       f"AVG TTK {ttk:4.2f}s", (W / 2, H - 29), WHITE, self.font, center=True)
        self._text(ov, "F1 assist  F2 fov  F3 boxes  F4 fps  F5 vision  TAB mode  B bone  [ ] fov  - = smooth  R reset  ESC pause",
                   (W / 2, H - 58), DIM, self.font_small, center=True)

        if self.paused:
            shade = pygame.Surface((W, H), pygame.SRCALPHA)
            shade.fill((5, 6, 14, 160))
            ov.blit(shade, (0, 0))
            self._text(ov, "NEON SENTINEL", (W / 2, H / 2 - 50), ACCENT, self.font_big, center=True)
            self._text(ov, "Click to start. Move the mouse to aim, hold left mouse to fire.", (W / 2, H / 2),
                       WHITE, self.font, center=True)
            self._text(ov, "ESC releases the mouse. This is an offline practice range.", (W / 2, H / 2 + 26),
                       DIM, self.font_small, center=True)

        self.screen.blit(ov, (0, 0))

    def _send_stats(self) -> None:
        now = time.perf_counter()
        if now - self.last_stats_send < 0.25:
            return
        self.last_stats_send = now
        self._send({"type": "stats", "data": {
            "fps": self.clock.get_fps(), "detect_ms": self.detector.last_ms,
            "targets": len(self.tracks), "kills": self.kills, "shots": self.shots,
            "hits": self.hits, "headshots": self.headshots,
            "locked": self.assist.target.id if self.assist.target else None,
        }})

    # Main loop ----------------------------------------------------------------
    def step(self, dt: float) -> None:
        s = self.s
        self._poll_inbox()
        mdx, mdy = self._handle_events()
        if self.demo:
            bx, by = self._bot_input(dt)
            mdx, mdy = mdx + bx, mdy + by

        if not self.paused:
            for e in self.enemies:
                e.update(dt, s.enemy_speed)
        self._draw_world()
        self._run_detection()

        if not self.paused:
            self.crosshair[0] += mdx
            self.crosshair[1] += mdy
            active = (s.activation == "Always" or
                      (s.activation == "Hold right mouse" and self.rmb) or
                      (s.activation == "While firing" and self.firing))
            ax, ay = self.assist.update(self.tracks, self.crosshair, s, dt, active)
            self.crosshair[0] += ax
            self.crosshair[1] += ay
            self.fire_cd -= dt
            if self.firing and self.fire_cd <= 0:
                self.fire_cd = 1.0 / max(1.0, s.fire_rate)
                self._shoot()
            self.crosshair[0] = min(W - 1, max(0, self.crosshair[0]))
            self.crosshair[1] = min(H - 1, max(0, self.crosshair[1]))
        self.muzzle = max(0.0, self.muzzle - dt)

        self.screen.blit(self.world, (0, 0))
        self._draw_hud(dt)
        pygame.display.flip()
        self._send_stats()
        self.frame += 1

    def run(self, max_frames: int | None = None, screenshot: str | None = None) -> None:
        if not self.demo:
            self.paused = True
        try:
            while self.running:
                dt = self.clock.tick(self.s.fps_cap) / 1000.0
                self.step(min(dt, 0.05) if dt > 0 else 1 / 60)
                if max_frames and self.frame >= max_frames:
                    break
            if screenshot:
                pygame.image.save(self.screen, screenshot)
        finally:
            self._send({"type": "closed"})
            pygame.quit()


def run_simulator_process(settings_dict: dict, inbox, outbox, demo: bool = False) -> None:
    """Entry point used by the control panel (runs in its own process)."""
    Simulator(Settings.from_dict(settings_dict), inbox, outbox, demo=demo).run()


def main() -> None:
    ap = argparse.ArgumentParser(description="Neon Sentinel aim-practice range")
    ap.add_argument("--demo", action="store_true", help="let a bot drive the mouse to showcase the assist")
    ap.add_argument("--profile", help="load settings from a JSON profile")
    ap.add_argument("--frames", type=int, help="quit after N frames (testing)")
    ap.add_argument("--screenshot", help="save the last frame to this PNG (testing)")
    ap.add_argument("--headless", action="store_true", help="no window (testing)")
    ap.add_argument("--seed", type=int)
    args = ap.parse_args()
    if args.headless:
        os.environ["SDL_VIDEODRIVER"] = "dummy"
    settings = Settings.load(args.profile) if args.profile else Settings()
    Simulator(settings, demo=args.demo, seed=args.seed).run(args.frames, args.screenshot)


if __name__ == "__main__":
    main()
