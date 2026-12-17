"""CustomTkinter control panel for the Neon Sentinel practice range.

The panel runs in the main process and starts the Pygame simulator in a
separate process. Settings stream to it live over a queue; the simulator
streams back FPS and accuracy stats.
"""
from __future__ import annotations

import multiprocessing as mp
import queue
import tkinter as tk
from tkinter import colorchooser, filedialog, messagebox

import customtkinter as ctk

from config import (ACTIVATION_MODES, AIM_BONES, FPS_CAPS, PROFILE_DIR, TARGET_MODES,
                    Settings)
from simulator import run_simulator_process

ACCENT = "#00e5ff"
ACCENT_HOVER = "#00b8cc"
DANGER = "#ff3b5c"
DANGER_HOVER = "#d92f4d"
OK = "#3ceb8c"
BG = "#0b0d17"
CARD = "#141827"
CARD_2 = "#1b2034"
MUTED = "#8a93ad"
LAST_PROFILE = PROFILE_DIR / "last.json"


def fps_label(v: int) -> str:
    return "Unlimited" if v == 0 else str(v)


class ControlPanel(ctk.CTk):
    def __init__(self) -> None:
        super().__init__()
        ctk.set_appearance_mode("dark")
        ctk.set_default_color_theme("dark-blue")
        self.title("Neon Sentinel - Control Panel")
        self.geometry("1040x700")
        self.minsize(960, 640)
        self.configure(fg_color=BG)

        self.settings = Settings()
        if LAST_PROFILE.exists():
            try:
                self.settings = Settings.load(LAST_PROFILE)
            except Exception:
                pass

        self.ctx = mp.get_context("spawn")
        self.proc = None
        self.inbox = None   # panel -> simulator
        self.outbox = None  # simulator -> panel
        self.vars: dict[str, tk.Variable] = {}
        self.value_labels: dict[str, tuple[ctk.CTkLabel, str]] = {}
        self._push_job = None
        self._loading = False

        self.grid_columnconfigure(1, weight=1)
        self.grid_rowconfigure(0, weight=1)
        self._build_sidebar()
        self._build_tabs()
        self._load_into_widgets(self.settings)

        self.protocol("WM_DELETE_WINDOW", self._on_close)
        self.after(200, self._poll)

    # ------------------------------------------------------------------ UI
    def _build_sidebar(self) -> None:
        side = ctk.CTkFrame(self, width=290, fg_color=CARD, corner_radius=0)
        side.grid(row=0, column=0, sticky="nsw")
        side.grid_propagate(False)
        side.grid_columnconfigure(0, weight=1)

        ctk.CTkLabel(side, text="NEON SENTINEL", font=ctk.CTkFont(size=26, weight="bold"),
                     text_color=ACCENT).grid(row=0, column=0, padx=22, pady=(26, 0), sticky="w")
        ctk.CTkLabel(side, text="AI aim assist trainer · offline practice range",
                     font=ctk.CTkFont(size=12), text_color=MUTED).grid(row=1, column=0, padx=22, sticky="w")

        self.status = ctk.CTkLabel(side, text="●  Simulator stopped", text_color=MUTED,
                                   font=ctk.CTkFont(size=13, weight="bold"))
        self.status.grid(row=2, column=0, padx=22, pady=(22, 8), sticky="w")

        self.launch_btn = ctk.CTkButton(side, text="▶  LAUNCH SIMULATOR", height=46,
                                        font=ctk.CTkFont(size=15, weight="bold"),
                                        fg_color=ACCENT, hover_color=ACCENT_HOVER, text_color=BG,
                                        command=self._toggle_sim)
        self.launch_btn.grid(row=3, column=0, padx=22, pady=6, sticky="ew")

        self.demo_var = tk.BooleanVar(value=False)
        ctk.CTkSwitch(side, text="Demo mode (bot drives the mouse)", variable=self.demo_var,
                      progress_color=ACCENT).grid(row=4, column=0, padx=24, pady=(4, 14), sticky="w")

        # Big ON/OFF toggles
        toggles = ctk.CTkFrame(side, fg_color="transparent")
        toggles.grid(row=5, column=0, padx=22, pady=4, sticky="ew")
        toggles.grid_columnconfigure((0, 1), weight=1)
        self.assist_btn = ctk.CTkButton(toggles, height=38, command=lambda: self._flip("assist_enabled"))
        self.assist_btn.grid(row=0, column=0, padx=(0, 4), sticky="ew")
        self.vision_btn = ctk.CTkButton(toggles, height=38, command=lambda: self._flip("detection_enabled"))
        self.vision_btn.grid(row=0, column=1, padx=(4, 0), sticky="ew")

        # Live stats
        stats = ctk.CTkFrame(side, fg_color=CARD_2, corner_radius=12)
        stats.grid(row=6, column=0, padx=22, pady=16, sticky="ew")
        stats.grid_columnconfigure((0, 1), weight=1)
        ctk.CTkLabel(stats, text="LIVE STATS", text_color=MUTED, font=ctk.CTkFont(size=11, weight="bold")
                     ).grid(row=0, column=0, columnspan=2, padx=14, pady=(10, 0), sticky="w")
        self.stat_labels = {}
        for i, (key, name) in enumerate([("fps", "FPS"), ("detect", "Detect ms"), ("targets", "Targets"),
                                         ("kills", "Kills"), ("acc", "Accuracy"), ("hs", "Headshot")]):
            cell = ctk.CTkFrame(stats, fg_color="transparent")
            cell.grid(row=1 + i // 2, column=i % 2, padx=14, pady=6, sticky="w")
            val = ctk.CTkLabel(cell, text="--", font=ctk.CTkFont(size=22, weight="bold"))
            val.pack(anchor="w")
            ctk.CTkLabel(cell, text=name, text_color=MUTED, font=ctk.CTkFont(size=11)).pack(anchor="w")
            self.stat_labels[key] = val
        ctk.CTkButton(stats, text="Reset stats", height=28, fg_color="transparent", border_width=1,
                      border_color=MUTED, command=self._reset_stats
                      ).grid(row=4, column=0, columnspan=2, padx=14, pady=(4, 12), sticky="ew")

        # Profiles
        prof = ctk.CTkFrame(side, fg_color="transparent")
        prof.grid(row=7, column=0, padx=22, pady=(0, 10), sticky="ew")
        prof.grid_columnconfigure((0, 1, 2), weight=1)
        for col, (text, cmd) in enumerate([("Save", self._save_profile), ("Load", self._load_profile),
                                           ("Defaults", self._reset_defaults)]):
            ctk.CTkButton(prof, text=text, height=30, fg_color=CARD_2, hover_color="#262c45",
                          command=cmd).grid(row=0, column=col, padx=3, sticky="ew")

        side.grid_rowconfigure(8, weight=1)
        ctk.CTkLabel(side, text="Runs only inside its own window.\nNo game files, memory or anti-cheat touched.",
                     text_color=MUTED, font=ctk.CTkFont(size=11), justify="left"
                     ).grid(row=9, column=0, padx=22, pady=16, sticky="sw")

    def _build_tabs(self) -> None:
        tabs = ctk.CTkTabview(self, fg_color=CARD, segmented_button_selected_color=ACCENT,
                              segmented_button_selected_hover_color=ACCENT_HOVER,
                              segmented_button_fg_color=CARD_2, text_color=BG)
        tabs.grid(row=0, column=1, padx=18, pady=14, sticky="nsew")
        for name in ("Aim Assist", "Detection", "FOV", "Performance", "Range"):
            tabs.add(name)
            tabs.tab(name).grid_columnconfigure(0, weight=1)

        t = self._scroll(tabs.tab("Aim Assist"))
        self._section(t, "Assist")
        self._switch(t, "assist_enabled", "Aim assist enabled")
        self._segmented(t, "activation", "Activation", ACTIVATION_MODES)
        self._segmented(t, "aim_bone", "Aim bone", AIM_BONES)
        self._option(t, "target_mode", "Target selection", TARGET_MODES)
        self._section(t, "Feel")
        self._slider(t, "sensitivity", "Mouse sensitivity", 0.1, 3.0, 58, "{:.2f}x")
        self._slider(t, "smoothness", "Smoothness (0 = snap)", 0.0, 0.98, 49, "{:.2f}")
        self._slider(t, "aim_speed", "Aim speed (max pull)", 100, 4000, 78, "{:.0f} px/s")
        self._section(t, "Prediction")
        self._switch(t, "prediction", "Lead moving targets")
        self._slider(t, "prediction_ms", "Lead time", 0, 200, 40, "{:.0f} ms")

        t = self._scroll(tabs.tab("Detection"))
        self._section(t, "Vision model")
        self._switch(t, "detection_enabled", "Enemy detection enabled")
        self._slider(t, "min_confidence", "Minimum confidence", 0.0, 1.0, 20, "{:.0%}")
        self._section(t, "Overlay")
        self._switch(t, "show_boxes", "Bounding boxes + labels")
        self._switch(t, "show_head_markers", "Head markers")
        self._switch(t, "show_target_line", "Target lock line")
        self._switch(t, "show_health_bars", "Enemy health bars (used by 'Lowest health')")

        t = self._scroll(tabs.tab("FOV"))
        self._section(t, "FOV circle")
        self._switch(t, "show_fov", "Show FOV circle")
        self._slider(t, "fov_radius", "Radius", 30, 500, 94, "{:.0f} px")
        self._slider(t, "fov_thickness", "Line thickness", 1, 8, 7, "{:.0f} px")
        self._slider(t, "fov_fill_alpha", "Fill opacity", 0, 120, 24, "{:.0f}")
        row = ctk.CTkFrame(t, fg_color="transparent")
        row.pack(fill="x", padx=16, pady=8)
        ctk.CTkLabel(row, text="Circle colour").pack(side="left")
        self.vars["fov_color"] = tk.StringVar(value=self.settings.fov_color)
        self.color_btn = ctk.CTkButton(row, text="", width=90, height=28, command=self._pick_color)
        self.color_btn.pack(side="right")
        for hexcol in ("#00e5ff", "#ff3b5c", "#3ceb8c", "#ffbe3c", "#b388ff", "#ffffff"):
            ctk.CTkButton(row, text="", width=24, height=24, fg_color=hexcol, hover_color=hexcol,
                          corner_radius=12, command=lambda c=hexcol: self._set_color(c)
                          ).pack(side="right", padx=3)

        t = self._scroll(tabs.tab("Performance"))
        self._section(t, "Frame rate")
        self._switch(t, "show_fps", "Show FPS counter")
        self._segmented(t, "fps_cap", "FPS cap", [fps_label(v) for v in FPS_CAPS])
        self._switch(t, "vsync", "VSync (applies on next launch)")
        self._section(t, "Detector cost")
        self._slider(t, "detection_interval", "Run detector every N frames", 1, 6, 5, "{:.0f}")
        self._slider(t, "detection_scale", "Detector input scale", 0.25, 1.0, 15, "{:.2f}x")
        ctk.CTkLabel(t, text="A lower scale and a higher interval give more FPS but less precise tracking.",
                     text_color=MUTED, font=ctk.CTkFont(size=12)).pack(anchor="w", padx=16, pady=4)

        t = self._scroll(tabs.tab("Range"))
        self._section(t, "Enemies")
        self._slider(t, "enemy_count", "Enemy count", 1, 12, 11, "{:.0f}")
        self._slider(t, "enemy_speed", "Enemy speed", 0.2, 2.5, 23, "{:.1f}x")
        self._section(t, "Weapon")
        self._slider(t, "fire_rate", "Fire rate", 1, 20, 19, "{:.0f} /s")
        self._slider(t, "recoil", "Recoil kick", 0, 20, 40, "{:.1f} px")

    # Widget helpers ---------------------------------------------------------
    def _scroll(self, parent) -> ctk.CTkScrollableFrame:
        frame = ctk.CTkScrollableFrame(parent, fg_color="transparent")
        frame.grid(row=0, column=0, sticky="nsew")
        parent.grid_rowconfigure(0, weight=1)
        return frame

    def _section(self, parent, title: str) -> None:
        ctk.CTkLabel(parent, text=title.upper(), text_color=ACCENT,
                     font=ctk.CTkFont(size=12, weight="bold")).pack(anchor="w", padx=16, pady=(16, 2))

    def _switch(self, parent, key: str, text: str) -> None:
        var = tk.BooleanVar(value=getattr(self.settings, key))
        self.vars[key] = var
        ctk.CTkSwitch(parent, text=text, variable=var, progress_color=ACCENT,
                      command=self._changed).pack(anchor="w", padx=16, pady=6)

    def _slider(self, parent, key, text, lo, hi, steps, fmt) -> None:
        var = tk.DoubleVar(value=getattr(self.settings, key))
        self.vars[key] = var
        row = ctk.CTkFrame(parent, fg_color="transparent")
        row.pack(fill="x", padx=16, pady=(8, 0))
        ctk.CTkLabel(row, text=text).pack(side="left")
        val = ctk.CTkLabel(row, text="", text_color=ACCENT, font=ctk.CTkFont(weight="bold"))
        val.pack(side="right")
        self.value_labels[key] = (val, fmt)
        ctk.CTkSlider(parent, from_=lo, to=hi, number_of_steps=steps, variable=var,
                      button_color=ACCENT, button_hover_color=ACCENT_HOVER, progress_color=ACCENT,
                      command=lambda _v: self._changed()).pack(fill="x", padx=16, pady=(2, 6))

    def _segmented(self, parent, key, text, values) -> None:
        cur = getattr(self.settings, key)
        var = tk.StringVar(value=fps_label(cur) if key == "fps_cap" else str(cur))
        self.vars[key] = var
        ctk.CTkLabel(parent, text=text).pack(anchor="w", padx=16, pady=(8, 2))
        ctk.CTkSegmentedButton(parent, values=values, variable=var, selected_color=ACCENT,
                               selected_hover_color=ACCENT_HOVER, text_color="#ffffff",
                               command=lambda _v: self._changed()).pack(fill="x", padx=16, pady=(0, 6))

    def _option(self, parent, key, text, values) -> None:
        var = tk.StringVar(value=getattr(self.settings, key))
        self.vars[key] = var
        ctk.CTkLabel(parent, text=text).pack(anchor="w", padx=16, pady=(8, 2))
        ctk.CTkOptionMenu(parent, values=values, variable=var, fg_color=CARD_2, button_color=CARD_2,
                          button_hover_color="#262c45", command=lambda _v: self._changed()
                          ).pack(fill="x", padx=16, pady=(0, 6))

    # Settings plumbing -------------------------------------------------------
    def _collect(self) -> dict:
        data = {}
        for key, var in self.vars.items():
            v = var.get()
            if key == "fps_cap":
                v = 0 if v == "Unlimited" else int(v)
            data[key] = v
        return data

    def _changed(self) -> None:
        if self._loading:
            return
        self.settings.update(self._collect())
        self._refresh_labels()
        if self._push_job is None:  # debounce slider drags
            self._push_job = self.after(40, self._push)

    def _push(self) -> None:
        self._push_job = None
        if self.inbox is not None:
            try:
                self.inbox.put_nowait({"type": "settings", "data": self.settings.to_dict()})
            except Exception:
                pass

    def _refresh_labels(self) -> None:
        s = self.settings
        for key, (label, fmt) in self.value_labels.items():
            label.configure(text=fmt.format(getattr(s, key)))
        self.color_btn.configure(fg_color=s.fov_color, hover_color=s.fov_color, text=s.fov_color)
        self.assist_btn.configure(text="ASSIST  ON" if s.assist_enabled else "ASSIST  OFF",
                                  fg_color=OK if s.assist_enabled else DANGER,
                                  hover_color=OK if s.assist_enabled else DANGER_HOVER, text_color=BG)
        self.vision_btn.configure(text="VISION  ON" if s.detection_enabled else "VISION  OFF",
                                  fg_color=ACCENT if s.detection_enabled else "#4a5068",
                                  hover_color=ACCENT_HOVER, text_color=BG)

    def _load_into_widgets(self, s: Settings) -> None:
        self._loading = True
        try:
            for key, var in self.vars.items():
                v = getattr(s, key)
                var.set(fps_label(v) if key == "fps_cap" else v)
        finally:
            self._loading = False
        self.settings = Settings.from_dict(s.to_dict())
        self._refresh_labels()

    def _flip(self, key: str) -> None:
        self.vars[key].set(not self.vars[key].get())
        self._changed()

    def _pick_color(self) -> None:
        _, hexcol = colorchooser.askcolor(color=self.settings.fov_color, title="FOV circle colour")
        if hexcol:
            self._set_color(hexcol)

    def _set_color(self, hexcol: str) -> None:
        self.vars["fov_color"].set(hexcol)
        self._changed()

    # Profiles ---------------------------------------------------------------
    def _save_profile(self) -> None:
        PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        path = filedialog.asksaveasfilename(initialdir=PROFILE_DIR, defaultextension=".json",
                                            filetypes=[("Profile", "*.json")])
        if path:
            self.settings.save(__import__("pathlib").Path(path))

    def _load_profile(self) -> None:
        path = filedialog.askopenfilename(initialdir=PROFILE_DIR, filetypes=[("Profile", "*.json")])
        if not path:
            return
        try:
            self._load_into_widgets(Settings.load(path))
        except Exception as exc:
            messagebox.showerror("Load profile", f"Could not load profile:\n{exc}")
            return
        self._push()

    def _reset_defaults(self) -> None:
        self._load_into_widgets(Settings())
        self._push()

    # Simulator process ---------------------------------------------------------
    def _toggle_sim(self) -> None:
        if self.proc and self.proc.is_alive():
            self._stop_sim()
        else:
            self._start_sim()

    def _start_sim(self) -> None:
        self.inbox, self.outbox = self.ctx.Queue(), self.ctx.Queue()
        self.proc = self.ctx.Process(target=run_simulator_process,
                                     args=(self.settings.to_dict(), self.inbox, self.outbox,
                                           bool(self.demo_var.get())), daemon=True)
        self.proc.start()
        self._set_running(True)

    def _stop_sim(self) -> None:
        if self.inbox is not None:
            try:
                self.inbox.put_nowait({"type": "quit"})
            except Exception:
                pass
        if self.proc:
            self.proc.join(timeout=2.0)
            if self.proc.is_alive():
                self.proc.terminate()
        self.proc = None
        self._set_running(False)

    def _set_running(self, running: bool) -> None:
        if running:
            self.status.configure(text="●  Simulator running", text_color=OK)
            self.launch_btn.configure(text="■  STOP SIMULATOR", fg_color=DANGER, hover_color=DANGER_HOVER,
                                      text_color="#ffffff")
        else:
            self.status.configure(text="●  Simulator stopped", text_color=MUTED)
            self.launch_btn.configure(text="▶  LAUNCH SIMULATOR", fg_color=ACCENT, hover_color=ACCENT_HOVER,
                                      text_color=BG)

    def _reset_stats(self) -> None:
        if self.inbox is not None:
            self.inbox.put_nowait({"type": "reset_stats"})

    def _poll(self) -> None:
        if self.outbox is not None:
            while True:
                try:
                    msg = self.outbox.get_nowait()
                except (queue.Empty, EOFError, OSError):
                    break
                kind = msg.get("type")
                if kind == "stats":
                    self._show_stats(msg["data"])
                elif kind == "settings_changed":  # hotkey pressed inside the simulator
                    self._load_into_widgets(Settings.from_dict(msg["data"]))
                elif kind == "closed":
                    self.proc = None
                    self._set_running(False)
        if self.proc is not None and not self.proc.is_alive():
            self.proc = None
            self._set_running(False)
        self.after(150, self._poll)

    def _show_stats(self, d: dict) -> None:
        shots, hits = d["shots"], d["hits"]
        L = self.stat_labels
        fps = d["fps"]
        L["fps"].configure(text=f"{fps:.0f}", text_color=OK if fps >= 55 else "#ffbe3c" if fps >= 30 else DANGER)
        L["detect"].configure(text=f"{d['detect_ms']:.1f}")
        L["targets"].configure(text=str(d["targets"]))
        L["kills"].configure(text=str(d["kills"]))
        L["acc"].configure(text=f"{hits / shots * 100:.0f}%" if shots else "--")
        L["hs"].configure(text=f"{d['headshots'] / hits * 100:.0f}%" if hits else "--")

    def _on_close(self) -> None:
        try:
            self.settings.save(LAST_PROFILE)
        except Exception:
            pass
        self._stop_sim()
        self.destroy()


def run_panel() -> None:
    ControlPanel().mainloop()
