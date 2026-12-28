// One command for everything, the same on macOS, Windows and Linux.
//   npm start            install what is missing, build, run, open the browser
//   npm run dev          the same with live reload, for changing the code
//   npm run setup:ibkr   add the optional Interactive Brokers package
// Only Node's own modules here: this runs before anything is installed.
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const at = (...p) => path.join(ROOT, ...p);
const win = process.platform === 'win32';
const mode = process.argv[2] || 'start';

const say = text => console.log(`\x1b[36m▸ ${text}\x1b[0m`);
const stop = (...lines) => { console.error(`\n\x1b[31m✖ ${lines[0]}\x1b[0m`); for (const l of lines.slice(1)) console.error(`  ${l}`); process.exit(1); };

// ---------- what this computer needs ----------

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) stop(`Node.js 22.13 or newer is needed (you have ${process.versions.node}).`, 'Get it from https://nodejs.org and run this again.');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  return r.status === 0;
}

// npm tells us where it lives; that also works on Windows, where "npm" is a script
const npm = (args, cwd) => (process.env.npm_execpath
  ? run(process.execPath, [process.env.npm_execpath, ...args], { cwd })
  : run('npm', args, { cwd, shell: win }));

const hash = files => {
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(f).update(fs.readFileSync(f));
  return h.digest('hex');
};
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const filesIn = dir => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name)).sort();

// exactly the versions in package-lock.json; repeated only when that file changes
function installPackages(dir, label) {
  const want = hash([path.join(dir, 'package-lock.json')]);
  const stamp = path.join(dir, 'node_modules', '.stock-tracker');
  if (read(stamp) === want) return;
  say(`Installing ${label} (first run or after an update)…`);
  if (!npm(['ci', '--no-audit', '--no-fund'], dir)) stop(`Could not install ${label}.`, 'Check the internet connection and the messages above, then run this again.');
  fs.writeFileSync(stamp, want);
}

function buildSite() {
  const addon = fs.existsSync(at('private')) ? fs.readdirSync(at('private')).filter(f => /\.(jsx?|css)$/.test(f)).sort().map(f => at('private', f)) : [];
  const want = hash([...filesIn(path.join(WEB, 'src')), ...addon, path.join(WEB, 'index.html'), path.join(WEB, 'vite.config.js'), path.join(WEB, 'package-lock.json')]);
  const stamp = path.join(WEB, 'dist', '.stock-tracker');
  if (read(stamp) === want) return;
  say('Building the site…');
  if (!npm(['run', 'build', '--silent'], WEB)) stop('Could not build the site.', 'See the messages above.');
  fs.writeFileSync(stamp, want);
}

// ---------- Python ----------

const VENV_PY = at('.venv', win ? 'Scripts/python.exe' : 'bin/python');
const works = ([cmd, ...pre], code) => spawnSync(cmd, [...pre, '-c', code], { stdio: 'ignore' }).status === 0;
const NEW_ENOUGH = 'import sys; sys.exit(sys.version_info < (3, 9))';
const pythons = () => [[VENV_PY], ['python3'], ['python'], ['py', '-3']].filter(p => (p[0] !== VENV_PY || fs.existsSync(VENV_PY)) && works(p, NEW_ENOUGH));

// a private folder (.venv) for the Python packages, so nothing on the computer changes
function pipInstall(files) {
  if (!fs.existsSync(VENV_PY)) {
    const [base] = pythons();
    if (!base) stop('Python 3.9 or newer is needed for market data.', 'Get it from https://python.org (on Windows, tick "Add python.exe to PATH") and run this again.');
    if (!run(base[0], [...base.slice(1), '-m', 'venv', at('.venv')])) stop('Could not create the Python folder .venv.', 'On Debian/Ubuntu: sudo apt install python3-venv');
  }
  const args = files.flatMap(f => ['-r', at(f)]);
  if (!run(VENV_PY, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...args])) stop('Could not install the Python packages.', 'Check the internet connection and the messages above, then run this again.');
  return [VENV_PY];
}

function pythonForData() {
  const ready = pythons().find(p => works(p, 'import curl_cffi'));
  if (ready) return ready;
  say('Installing the market data package…');
  return pipInstall(['requirements.txt']);
}

// ---------- running ----------

const children = new Set();
let closing = false;
function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  for (const c of children) c.kill();
  setTimeout(() => process.exit(code), 300);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown(0));

function part(name, cmd, args, { env, cwd = ROOT, needed = true } = {}) {
  const started = Date.now();
  const c = spawn(cmd, args, { cwd, env: { ...process.env, PYTHONUNBUFFERED: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(c);
  for (const s of [c.stdout, c.stderr]) {
    let rest = '';
    s.setEncoding('utf8').on('data', d => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) if (x.trim()) console.log(`[${name}] ${x}`); });
  }
  c.on('error', e => console.error(`[${name}] ${e.message}`));
  c.on('close', () => {
    children.delete(c);
    if (closing) return;
    if (Date.now() - started > 5000) { // it ran fine and then died: bring it back, the rest keeps working
      console.log(`[${name}] stopped — starting it again`);
      setTimeout(() => { if (!closing) part(name, cmd, args, { env, cwd, needed }); }, 1000);
    } else if (needed) { console.error(`\n✖ "${name}" could not start — see the message above.`); shutdown(1); }
  });
}

const portFree = port => new Promise(r => { const s = net.createServer().once('error', () => r(false)).listen(port, '127.0.0.1', () => s.close(() => r(true))); });

async function main() {
  if (mode === 'setup:ibkr') { pipInstall(['requirements.txt', 'requirements-ibkr.txt']); say('Interactive Brokers support is ready. Start the site again with: npm start'); return; }
  const dev = mode === 'dev';
  if (!dev && mode !== 'start') stop(`Unknown option: ${mode}`);

  const sitePort = Number(process.env.SITE_PORT) || 5173;
  const apiPort = dev ? Number(process.env.API_PORT) || 3001 : sitePort;
  const dataPort = Number(process.env.YPROXY_PORT) || 3002;
  for (const p of new Set([sitePort, apiPort, dataPort])) {
    if (!(await portFree(p))) stop(`Port ${p} is already in use.`, 'The site is probably already running in another window. Close that one first.');
  }

  installPackages(ROOT, 'the server');
  installPackages(WEB, 'the site');
  const py = pythonForData();
  if (!dev) buildSite();

  part('data', py[0], [...py.slice(1), at('server', 'yproxy.py')], { env: { YPROXY_PORT: String(dataPort) } });
  const ib = pythons().find(p => works(p, 'import ib_async'));
  if (ib) part('ibkr', ib[0], [...ib.slice(1), at('server', 'ibbridge.py')], { needed: false });
  part('server', process.execPath, ['--disable-warning=ExperimentalWarning', at('server', 'index.js')], { env: { API_PORT: String(apiPort), YF_PROXY: `http://127.0.0.1:${dataPort}/yf` } });
  if (dev) part('site', process.execPath, [path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(sitePort), '--strictPort'], { cwd: WEB, env: { API_PORT: String(apiPort) } });

  const url = `http://localhost:${sitePort}`;
  const answers = u => fetch(u).then(r => r.status < 500, () => false);
  for (let i = 0; i < 300 && !closing; i++) { // up to a minute
    if (await answers(`${url}/api/me`) && await answers(`http://127.0.0.1:${dataPort}/health`)) {
      console.log(`\n\x1b[32m✔ Stock Tracker is running: ${url}\x1b[0m\n  Leave this window open. Press Ctrl+C to stop.\n`);
      if (!dev && !process.env.NO_OPEN && !process.env.CI) {
        const [cmd, ...a] = win ? ['cmd', '/c', 'start', '', url] : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
        spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
      }
      return;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  if (!closing) stop('The site did not answer in time — see the messages above.');
}
main().catch(e => stop(e.message));
