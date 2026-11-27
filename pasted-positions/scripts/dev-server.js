// The API for `npm run dev`: runs server/index.js and restarts it when a file in server/ changes. Used instead of
// `node --watch`, which on Windows with last-access time updates on also restarts when a file is only read (Node
// importing it at startup, an editor or a search opening it): the access time changes, and its watcher counts that.
// Here a file counts as changed only when its modified time or size does, or it is added or removed.
//
// node scripts/dev-server.js [folder to watch] [script to run], both relative to the project folder
// (default: server server/index.js)

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const [folder = 'server', script = 'server/index.js'] = process.argv.slice(2);
const WATCHED = path.resolve(ROOT, folder);
const ENTRY = path.resolve(ROOT, script);
// An editor's save can be several events (write, rename): one restart for them all
const SETTLE_MS = 150;

/** What a change is judged by: "<modified time>:<size>" of a file, null for no file (or a folder). */
function stampOf(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : null;
  } catch {
    return null;
  }
}

const stamps = new Map();
for (const name of fs.readdirSync(WATCHED, { recursive: true })) {
  const file = path.join(WATCHED, name);
  stamps.set(file, stampOf(file));
}

let child = null;
let restartOnExit = false;
let settle = null;
const changed = new Set();

function run() {
  child = spawn(process.execPath, [ENTRY], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    child = null;
    if (restartOnExit) {
      restartOnExit = false;
      run();
    } else {
      console.log(`'${script}' stopped (${signal ?? `exit code ${code}`}). Waiting for a file change to restart it...`);
    }
  });
}

function restart() {
  console.log(`Change detected in ${[...changed].map((file) => `'${path.relative(ROOT, file)}'`).join(', ')}`);
  console.log(`Restarting '${script}'`);
  changed.clear();
  if (child) {
    restartOnExit = true;
    child.kill();
  } else {
    run();
  }
}

fs.watch(WATCHED, { recursive: true }, (event, name) => {
  if (!name) return;
  const file = path.join(WATCHED, name);
  const stamp = stampOf(file);
  // Only its access time changed, or a file came and went before it was looked at
  if ((stamps.get(file) ?? null) === stamp) return;
  stamps.set(file, stamp);
  changed.add(file);
  clearTimeout(settle);
  settle = setTimeout(restart, SETTLE_MS);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child?.kill();
    process.exit(0);
  });
}

run();
