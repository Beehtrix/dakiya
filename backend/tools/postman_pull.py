"""Download Postman workspaces (collections and environments) to a local folder.

Standard library only. Reads the API key from the POSTMAN_API_KEY environment variable
(never from an argument, so it stays out of shell history). It only reads from Postman.

    python tools/postman_pull.py --list
    python tools/postman_pull.py --out C:\\Users\\you\\postman-dump
    python tools/postman_pull.py --out ... --workspace <id> --workspace <id>

Safe to re-run with the same --out: files already downloaded are skipped, so an
interrupted run resumes where it stopped. Downloads run in parallel (--workers).

The output holds real tokens and passwords in plain text. Keep it outside any Git
repository and delete it after the import.
"""

import argparse
import http.client
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

API = "https://api.getpostman.com"
TIMEOUT = 120  # seconds per call; big collections can be slow
MIN_GAP = 0.12  # seconds between any two calls across all workers (about 8 per second)

_gap_lock = threading.Lock()
_next_slot = 0.0


def _throttle() -> None:
    global _next_slot
    with _gap_lock:
        now = time.monotonic()
        wait = max(0.0, _next_slot - now)
        _next_slot = max(now, _next_slot) + MIN_GAP
    if wait:
        time.sleep(wait)


def call(path: str, key: str):
    request = urllib.request.Request(API + path, headers={"X-Api-Key": key, "Accept": "application/json"})
    for attempt in range(1, 7):
        _throttle()
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                sys.exit(f"Postman rejected the API key (HTTP {exc.code}).")
            if exc.code == 429 or exc.code >= 500:
                wait = int(exc.headers.get("Retry-After") or 0) or 5 * attempt
                print(f"  HTTP {exc.code} on {path}, waiting {wait}s ...", file=sys.stderr)
                time.sleep(wait)
                continue
            raise
        except (TimeoutError, socket.timeout, urllib.error.URLError, ConnectionError, http.client.HTTPException) as exc:
            wait = 3 * attempt
            print(f"  {type(exc).__name__} on {path}, retry {attempt}/6 in {wait}s ...", file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError(f"Gave up on {path} after 6 attempts.")


def slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "-", text).strip("-")[:60] or "workspace"


def write(path: Path, data) -> None:
    """Write through a temp file, so a half-written file never counts as downloaded."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".part")
    temp.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    temp.replace(path)


def fetch_item(key: str, path: Path, api_path: str, field: str) -> str:
    if path.exists():
        return "skipped"
    write(path, call(api_path, key)[field])
    return "downloaded"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--list", action="store_true", help="Only list the workspaces the key can see.")
    parser.add_argument("--out", help="Folder to write into. Re-use it to resume.")
    parser.add_argument("--workspace", action="append", default=[], help="Workspace id to pull. Repeatable. Default: all.")
    parser.add_argument("--workers", type=int, default=4, help="Parallel downloads (default 4).")
    args = parser.parse_args()

    key = os.environ.get("POSTMAN_API_KEY", "").strip()
    if not key:
        sys.exit("Set POSTMAN_API_KEY first.")

    workspaces = call("/workspaces", key).get("workspaces", [])
    if args.workspace:
        workspaces = [w for w in workspaces if w["id"] in args.workspace]
    print(f"{len(workspaces)} workspace(s)")
    if args.list:
        for w in workspaces:
            print(f"  {w['id']}  {w.get('type', '?'):9}  {w['name']}")
        return
    if not args.out:
        sys.exit("Give --out <folder>, or use --list.")
    out = Path(args.out)

    # Step 1: list each workspace's contents (cheap calls), in parallel.
    def describe(w):
        detail = call(f"/workspaces/{w['id']}", key)["workspace"]
        return w, detail.get("collections") or [], detail.get("environments") or []

    jobs = []  # (label, path, api_path, field)
    with ThreadPoolExecutor(args.workers) as pool:
        for number, future in enumerate(as_completed([pool.submit(describe, w) for w in workspaces]), 1):
            w, collections, environments = future.result()
            folder = out / f"{slug(w['name'])}-{w['id'][:8]}"
            write(folder / "workspace.json", {"id": w["id"], "name": w["name"], "type": w.get("type")})
            for c in collections:
                jobs.append((f"{w['name']} / {c.get('name', c['id'])}", folder / "collections" / f"{c['id']}.json", f"/collections/{c['uid']}", "collection"))
            for e in environments:
                jobs.append((f"{w['name']} / env {e.get('name', e['id'])}", folder / "environments" / f"{e['id']}.json", f"/environments/{e['uid']}", "environment"))
            print(f"  listed {number}/{len(workspaces)}: {w['name']}")

    # Step 2: download the collections and environments, in parallel, skipping finished ones.
    print(f"{len(jobs)} item(s) to fetch (existing files are skipped)")
    failed = []
    done = 0
    with ThreadPoolExecutor(args.workers) as pool:
        futures = {pool.submit(fetch_item, key, path, api_path, field): label for label, path, api_path, field in jobs}
        for future in as_completed(futures):
            done += 1
            label = futures[future]
            try:
                status = future.result()
            except Exception as exc:
                failed.append(label)
                print(f"  [{done}/{len(jobs)}] FAILED {label}: {type(exc).__name__}: {exc}", file=sys.stderr)
            else:
                if status == "downloaded":
                    print(f"  [{done}/{len(jobs)}] {label}")

    if failed:
        print(f"\n{len(failed)} item(s) failed. Run the same command again to retry only those.", file=sys.stderr)
        sys.exit(1)
    print(f"Done. Output in {out}. It contains secrets: keep it out of Git and delete it after the import.")


if __name__ == "__main__":
    main()
