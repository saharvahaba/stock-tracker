// Starts the site like a new user would and checks that every part answers. Used by CI.
const { spawn } = require('child_process');
const path = require('path');
const env = { ...process.env, NO_OPEN: '1', SITE_PORT: '5273', YPROXY_PORT: '5274', DB_PATH: path.join(require('os').tmpdir(), `smoke-${process.pid}.sqlite`) };
const child = spawn(process.execPath, [path.join(__dirname, 'start.js'), 'start'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
const end = (code, msg) => { console.log(msg); child.kill(); setTimeout(() => process.exit(code), 1500); };
const timer = setTimeout(() => end(1, '✖ not ready after 6 minutes'), 360000);
let ran = false;
child.on('exit', c => { if (!ran) { clearTimeout(timer); process.exit(c || 1); } });
child.stdout.on('data', async d => {
  process.stdout.write(d);
  if (ran || !String(d).includes('is running')) return;
  ran = true;
  clearTimeout(timer);
  try {
    const html = await (await fetch('http://localhost:5273/')).text();
    const script = html.match(/src="(\/assets\/[^"]+\.js)"/);
    const checks = {
      page: html.includes('id="root"') && Boolean(script),
      script: script && (await fetch(`http://localhost:5273${script[1]}`)).ok,
      lists: Array.isArray(await (await fetch('http://localhost:5273/api/watchlists')).json()),
      'market data package': (await (await fetch('http://127.0.0.1:5274/health')).json()).ok === true
    };
    for (const [k, ok] of Object.entries(checks)) console.log(`${ok ? '✔' : '✖'} ${k}`);
    const bad = Object.values(checks).includes(false) || Object.values(checks).includes(null);
    end(bad ? 1 : 0, bad ? '✖ smoke test failed' : '✔ smoke test passed');
  } catch (e) { end(1, `✖ ${e.message}`); }
});
