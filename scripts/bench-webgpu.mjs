import { spawn, spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

function parseArgs(argv) {
  const get = (flag, fallback) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : fallback;
  };
  return {
    port: Number(get('--port', '4181')),
    cdpPort: Number(get('--cdp-port', '9229')),
    outPath: resolve(REPO_ROOT, get('--out', '.private/tmp/speed-baseline/baseline_v1.json')),
    headless: argv.includes('--headless'),
    timeoutMs: Number(get('--timeout-ms', '240000')),
  };
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  }
}

async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForCdpTarget(cdpPort, matchUrlPart, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const found = targets.find((t) => t.type === 'page' && t.url.includes(matchUrlPart) && t.webSocketDebuggerUrl);
        if (found) return found;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for CDP page target matching ${matchUrlPart}`);
}

function createCdpClient(wsUrl) {
  return new Promise((resolveClient, rejectClient) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 0;
    const inflight = new Map();
    const listeners = new Map();

    ws.onopen = () => {
      resolveClient({
        send: (method, params = {}, timeoutMs = 30000) => {
          const id = ++nextId;
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              inflight.delete(id);
              reject(new Error(`CDP timeout (${timeoutMs}ms) on ${method}`));
            }, timeoutMs);
            inflight.set(id, { resolve, reject, timer });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        on: (eventMethod, fn) => {
          if (!listeners.has(eventMethod)) listeners.set(eventMethod, []);
          listeners.get(eventMethod).push(fn);
        },
        close: () => ws.close(),
      });
    };

    ws.onerror = (err) => rejectClient(new Error(`CDP WebSocket error: ${err.message ?? 'unknown'}`));
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const item = inflight.get(msg.id);
        if (!item) return;
        clearTimeout(item.timer);
        inflight.delete(msg.id);
        if (msg.error) item.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        else item.resolve(msg.result);
      } else if (msg.method && listeners.has(msg.method)) {
        for (const fn of listeners.get(msg.method)) fn(msg.params);
      }
    };
  });
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const profileDir = resolve(REPO_ROOT, `.private/tmp/speed-baseline/chrome-profile-${process.pid}`);
  await mkdir(dirname(opts.outPath), { recursive: true });
  await rm(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {});
  await mkdir(profileDir, { recursive: true });

  let chromeExe = null;
  const { access } = await import('node:fs/promises');
  for (const cand of CHROME_CANDIDATES) {
    try { await access(cand); chromeExe = cand; break; } catch {}
  }
  if (!chromeExe) throw new Error('Could not find Chrome/Edge executable');

  const viteArgs = [
    resolve(REPO_ROOT, 'node_modules/vite/bin/vite.js'),
    '--config', resolve(REPO_ROOT, 'showcase/vite.config.js'),
    '--host', '127.0.0.1',
    '--port', String(opts.port),
    '--strictPort',
  ];
  const viteProc = spawn(process.execPath, viteArgs, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let viteLog = '';
  viteProc.stdout.on('data', (d) => { viteLog += d.toString(); });
  viteProc.stderr.on('data', (d) => { viteLog += d.toString(); });

  let chromeProc = null;
  let cdp = null;
  try {
    const targetUrl = `http://127.0.0.1:${opts.port}/bench.html`;
    await waitForHttp(targetUrl, 20000);

    const chromeArgs = [
      `--remote-debugging-port=${opts.cdpPort}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--enable-unsafe-webgpu',
      ...(opts.headless ? ['--headless=new'] : ['--window-position=-2400,-2400', '--window-size=1280,900']),
      targetUrl,
    ];
    chromeProc = spawn(chromeExe, chromeArgs, { cwd: REPO_ROOT, stdio: 'ignore' });
    const target = await waitForCdpTarget(opts.cdpPort, '/bench.html', 20000);
    cdp = await createCdpClient(target.webSocketDebuggerUrl);

    const consoleErrors = [];
    const pageExceptions = [];
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') consoleErrors.push(p.args?.map((a) => a.value ?? a.description).join(' ') ?? 'console.error');
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageExceptions.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'exception');
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') consoleErrors.push(`${p.entry.source}: ${p.entry.text}`);
    });

    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    // Wait until window.runSatsukiBench is defined (module script finished loading)
    const readyDeadline = Date.now() + 20000;
    while (Date.now() < readyDeadline) {
      const chk = await cdp.send('Runtime.evaluate', { expression: 'typeof window.runSatsukiBench', returnByValue: true });
      if (chk.result?.value === 'function') break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const evalRes = await cdp.send(
      'Runtime.evaluate',
      { expression: 'window.runSatsukiBench()', awaitPromise: true, returnByValue: true },
      opts.timeoutMs,
    );
    if (evalRes.exceptionDetails) {
      throw new Error(`Browser exception: ${evalRes.exceptionDetails.exception?.description ?? evalRes.exceptionDetails.text}`);
    }

    const report = {
      ...evalRes.result.value,
      runner: { headless: opts.headless, consoleErrors, pageExceptions },
    };
    await writeFile(opts.outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

    const gpu = report.coldLoad?.gpuInfo ?? {};
    const s = report.summary;
    console.log(`\n=== Satsuki WebGPU Baseline (${opts.outPath}) ===`);
    console.log(`GPU: ${gpu.description || gpu.device || gpu.vendor || 'unknown'} | fallback=${gpu.isFallbackAdapter}`);
    console.log(`Cold load: ${report.coldLoad.totalLoadMs} ms (tok=${report.coldLoad.tokenizerLoadMs} ms, model=${report.coldLoad.modelLoadMs} ms)`);
    console.log(`Cold 1st run (${report.coldFirstRun.id}): ${report.coldFirstRun.totalGenMs} ms (TTFT=${report.coldFirstRun.ttftMs} ms, ${report.coldFirstRun.decodeTps} tok/s)`);
    console.log(`Compile OK: ${s.singleShotCompileOk}/${s.singleShotTotal} single-shot | chain=${s.chainCompileOk} (statePreserved=${s.chainStatePreserved}) | extraAfterEnd=${s.extraTextAfterEndCount}`);
    console.log(`Steady TTFT (p50/p95): ${s.ttftMs.p50} / ${s.ttftMs.p95} ms (short=${s.shortPrefillTtftMs.p50} ms, long=${s.longPrefillTtftMs.p50} ms)`);
    console.log(`Steady Decode (p50/p95): ${s.decodeTps.p50} / ${s.decodeTps.p95} tok/s | Total E2E (p50/p95): ${s.timeToValidUiMs.p50} / ${s.timeToValidUiMs.p95} ms`);
    console.log(`JS Processor overhead (p50/p95): ${s.processorTotalMs.p50} / ${s.processorTotalMs.p95} ms`);
    console.log(`Prod worker.js parity: allMatch=${s.prodParity.allMatch} (${s.prodParity.cases.map((c) => `${c.id}:${c.textMatch}`).join(', ')})`);
    console.log(`Console/Page errors: ${consoleErrors.length}/${pageExceptions.length}`);
  } catch (err) {
    if (viteLog) console.error('Vite output:\n', viteLog);
    throw err;
  } finally {
    cdp?.close();
    killTree(chromeProc?.pid);
    killTree(viteProc?.pid);
    await new Promise((r) => setTimeout(r, 300));
    await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
