#!/usr/bin/env python3
"""Stop local Codebase Graph listeners (API :8765 and Vite :5173).

Usage:
  python scripts/stop_servers.py           # both ports
  python scripts/stop_servers.py --api     # API only (8765)
  python scripts/stop_servers.py --ui      # Vite only (5173)
"""

from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
from pathlib import Path

API_PORT = 8765
UI_PORT = 5173


def _pids_listening_windows(port: int) -> set[int]:
    try:
        out = subprocess.check_output(["netstat", "-ano"], text=True, errors="replace")
    except (OSError, subprocess.CalledProcessError):
        return set()
    needle = f":{port}"
    pids: set[int] = set()
    for line in out.splitlines():
        if "LISTENING" not in line.upper():
            continue
        if needle not in line:
            continue
        parts = line.split()
        addr = next((p for p in parts if needle in p), "")
        # Exact port end: 127.0.0.1:8765 or [::1]:8765 — not :87650
        if not (addr.endswith(needle) or addr.rstrip("]").endswith(needle)):
            continue
        try:
            pids.add(int(parts[-1]))
        except (ValueError, IndexError):
            continue
    return {p for p in pids if p > 0}


def _pids_listening_unix(port: int) -> set[int]:
    pids: set[int] = set()
    for cmd in (
        ["lsof", f"-tiTCP:{port}", "-sTCP:LISTEN"],
        ["fuser", f"{port}/tcp"],
    ):
        try:
            out = subprocess.check_output(cmd, text=True, errors="replace", stderr=subprocess.DEVNULL)
        except (OSError, subprocess.CalledProcessError):
            continue
        for tok in out.replace("\n", " ").split():
            try:
                pids.add(int(tok))
            except ValueError:
                continue
        if pids:
            break
    return {p for p in pids if p > 0}


def pids_listening(port: int) -> set[int]:
    if os.name == "nt":
        return _pids_listening_windows(port)
    return _pids_listening_unix(port)


def kill_pid(pid: int) -> bool:
    me = os.getpid()
    if pid == me or pid == os.getppid():
        return False
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                check=False,
                capture_output=True,
                text=True,
            )
            return True
        os.kill(pid, signal.SIGTERM)
        return True
    except (OSError, ProcessLookupError):
        return False


def stop_port(port: int, label: str) -> int:
    pids = pids_listening(port)
    if not pids:
        print(f"{label} (:{port}): nothing listening")
        return 0
    killed = 0
    for pid in sorted(pids):
        if kill_pid(pid):
            print(f"{label} (:{port}): stopped PID {pid}")
            killed += 1
        else:
            print(f"{label} (:{port}): skipped PID {pid}")
    return killed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", action="store_true", help=f"Only free API port {API_PORT}")
    parser.add_argument("--ui", action="store_true", help=f"Only free Vite port {UI_PORT}")
    args = parser.parse_args()

    do_api = True
    do_ui = True
    if args.api and not args.ui:
        do_api, do_ui = True, False
    elif args.ui and not args.api:
        do_api, do_ui = False, True

    total = 0
    if do_api:
        total += stop_port(API_PORT, "API")
    if do_ui:
        total += stop_port(UI_PORT, "Vite")
    if total == 0:
        print("Already clear.")
    else:
        print(f"Done — stopped {total} process(es).")
    return 0


if __name__ == "__main__":
    # Allow running as `python scripts/stop_servers.py` from repo root
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    raise SystemExit(main())
