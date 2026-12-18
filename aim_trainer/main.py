"""Neon Sentinel launcher.

    python main.py            control panel (launch the simulator from it)
    python main.py --no-panel simulator only, with keyboard hotkeys
    python main.py --demo     simulator only, a bot drives the mouse
"""
import multiprocessing as mp
import sys


def main() -> None:
    args = sys.argv[1:]
    if "--no-panel" in args or "--demo" in args:
        from simulator import main as sim_main
        sys.argv = [sys.argv[0]] + [a for a in args if a != "--no-panel"]
        sim_main()
    else:
        from control_panel import run_panel
        run_panel()


if __name__ == "__main__":
    mp.freeze_support()
    main()
