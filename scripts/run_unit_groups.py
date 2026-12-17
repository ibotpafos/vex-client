"""Run every canonical unit group in parallel, retaining failures instead of short-circuiting."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import shlex
import signal
import subprocess
import time


import threading


_active_pgids_lock = threading.Lock()
_active_pgids: set[int] = set()


def _kill_pgid(pgid: int) -> None:
    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def _run_group(index: int, command: str, root: Path, env: dict[str, str], output: Path) -> tuple[int, dict]:
    name = f'unit-{index}'
    started = time.monotonic()
    try:
        child = subprocess.Popen(shlex.split(command), cwd=root, env=env,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        with _active_pgids_lock:
            _active_pgids.add(child.pid)
        try:
            try:
                stdout, stderr = child.communicate(timeout=300)
                code = child.returncode
            except subprocess.TimeoutExpired:
                _kill_pgid(child.pid)
                stdout, stderr = child.communicate()
                stderr += b'\nTIMEOUT after 300 seconds\n'
                code = 124
        finally:
            # npm/tsx children must not survive a timeout or interrupt.
            _kill_pgid(child.pid)
            with _active_pgids_lock:
                _active_pgids.discard(child.pid)
            child.wait()
    except OSError as error:
        stdout, stderr, code = b'', str(error).encode(), 127
    (output / f'{name}.stdout').write_bytes(stdout)
    (output / f'{name}.stderr').write_bytes(stderr)
    row = {'name': name, 'command': command, 'exit': code,
           'seconds': round(time.monotonic() - started, 2),
           'stdout': f'{name}.stdout', 'stderr': f'{name}.stderr'}
    print(f'{name}: {"PASS" if code == 0 else "FAIL"} (exit {code}) {command}', flush=True)
    return index, row


def main():
    root = Path.cwd()
    commands = json.loads((root / 'package.json').read_text())['scripts']['test:unit'].split(' && ')
    output = root / '.test-results/unit'
    output.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, CI='1', PATH=str(root / 'node_modules/.bin') + os.pathsep + os.environ['PATH'])
    raw_workers = int(os.environ.get('VEX_UNIT_WORKERS', '1') or '1')
    workers = max(1, min(raw_workers if raw_workers > 0 else (os.cpu_count() or 2), len(commands), 8))
    results: dict[int, dict] = {}
    try:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(_run_group, idx, cmd, root, env, output) for idx, cmd in enumerate(commands, 1)]
            for fut in as_completed(futures):
                idx, row = fut.result()
                results[idx] = row
    except KeyboardInterrupt:
        with _active_pgids_lock:
            pgids = list(_active_pgids)
        for pgid in pgids:
            _kill_pgid(pgid)
        raise
    rows = [results[idx] for idx in sorted(results)]
    (output / 'results.json').write_text(json.dumps(rows, indent=2) + '\n')
    failures = sum(row['exit'] != 0 for row in rows)
    print(f'{len(rows)} groups: {len(rows) - failures} passed, {failures} failed. Report: {output / "results.json"}')
    return int(failures > 0)


if __name__ == '__main__':
    raise SystemExit(main())
