import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const POLLER_PATH = resolve('scripts/rpi4_deploy_poller.py');

function runPy(code) {
  const out = execFileSync('python3', ['-c', code, POLLER_PATH], {
    encoding: 'utf8',
    env: { ...process.env, IB_CD_REEXEC: '' },
  });
  return JSON.parse(out.trim().split('\n').at(-1));
}

test('rpi4_deploy_poller maybe_self_update: no-op when files are identical or same path', () => {
  const res = runPy(`
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("poller", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

called = []
with tempfile.TemporaryDirectory() as d:
    p = Path(d)
    a = p / "deploy_poller.py"
    b = p / "repo_poller.py"
    a.write_text("print('v1')\\n", encoding="utf-8")
    b.write_text("print('v1')\\n", encoding="utf-8")
    same_content = mod.maybe_self_update(current_script=a, repo_script=b, exec_fn=lambda *x: called.append(x))
    same_path = mod.maybe_self_update(current_script=a, repo_script=a, exec_fn=lambda *x: called.append(x))
print(json.dumps({"same_content": same_content, "same_path": same_path, "called": len(called)}))
`);
  assert.deepEqual(res, { same_content: false, same_path: false, called: 0 });
});

test('rpi4_deploy_poller maybe_self_update: atomically updates, releases flock, sets guard, and calls execv', () => {
  const res = runPy(`
import fcntl, importlib.util, json, os, stat, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("poller", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

calls = []
with tempfile.TemporaryDirectory() as d:
    p = Path(d)
    dst = p / "deploy_poller.py"
    src = p / "repo_poller.py"
    lock_path = p / "deploy.lock"
    dst.write_text("VERSION = 1\\n", encoding="utf-8")
    src.write_text("VERSION = 2\\n", encoding="utf-8")
    lf = open(lock_path, "w")
    fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def fake_exec(exe, argv):
        with open(lock_path, "w") as probe:
            fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(probe, fcntl.LOCK_UN)
        calls.append({"exe": exe, "argv": argv, "reexec": os.environ.get("IB_CD_REEXEC")})

    updated = mod.maybe_self_update(lock_file=lf, current_script=dst, repo_script=src, exec_fn=fake_exec)
    mode = stat.S_IMODE(dst.stat().st_mode)
    content = dst.read_text(encoding="utf-8")
    leftovers = [f.name for f in p.iterdir() if f.name.startswith(".deploy_poller.")]
    guarded = mod.maybe_self_update(current_script=dst, repo_script=src, exec_fn=fake_exec)
print(json.dumps({
    "updated": updated,
    "guarded": guarded,
    "content": content,
    "mode": oct(mode),
    "leftovers": leftovers,
    "calls": len(calls),
    "reexec": calls[0]["reexec"],
    "exec_target_matches": calls[0]["argv"][1] == str(dst.resolve()),
}))
`);
  assert.deepEqual(res, {
    updated: true,
    guarded: false,
    content: 'VERSION = 2\n',
    mode: '0o755',
    leftovers: [],
    calls: 1,
    reexec: '1',
    exec_target_matches: true,
  });
});

test('rpi4_deploy_poller maybe_self_update: rejects invalid Python syntax without touching installed script', () => {
  const res = runPy(`
import importlib.util, json, sys, tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("poller", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

called = []
with tempfile.TemporaryDirectory() as d:
    p = Path(d)
    dst = p / "deploy_poller.py"
    src = p / "repo_poller.py"
    dst.write_text("VERSION = 1\\n", encoding="utf-8")
    src.write_text("def broken(:\\n", encoding="utf-8")
    raised = False
    try:
        mod.maybe_self_update(current_script=dst, repo_script=src, exec_fn=lambda *x: called.append(x))
    except SyntaxError:
        raised = True
    content = dst.read_text(encoding="utf-8")
    leftovers = [f.name for f in p.iterdir() if f.name.startswith(".deploy_poller.")]
print(json.dumps({"raised": raised, "content": content, "leftovers": leftovers, "called": len(called)}))
`);
  assert.deepEqual(res, {
    raised: true,
    content: 'VERSION = 1\n',
    leftovers: [],
    called: 0,
  });
});
