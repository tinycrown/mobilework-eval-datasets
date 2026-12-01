const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require(path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

const sample = 'D:/myCode/mw/test_data/测试表_含图片.xlsx';
const filename = path.basename(sample);
const query = '请使用 read_document 只读检查附件《测试表_含图片.xlsx》，只回答工作表数量。';
const forced = process.argv.includes('--forced-fallback');
const mode = forced ? 'forced-fallback' : 'normal';
const started = Date.now();
const out = path.join(__dirname, 'excel-ui-' + mode + '-' + started + '.ndjson');
const write = (kind, fields = {}) => fs.appendFileSync(out, JSON.stringify({ at: new Date().toISOString(), kind, ...fields }) + '\n');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const validId = s => typeof s === 'string' && /^[\w-]{1,128}$/.test(s);
let page, sid, messageID, stage = 'connect', db, injected = false;
const checkOnly = process.argv.includes('--check');
const octet = 'application/octet-stream';
const unsupportedFileMessage = "'file part media type application/octet-stream' functionality not supported.";
let captureDir, submittedInline = false, historyFileStored = false;
const within = (fn, ms) => Promise.race([fn(), pause(ms).then(() => { throw Error('timeout'); })]);

function activeCapture() {
  const command = [
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'activity-recorder\\.mjs' -and $_.CommandLine -like '*127.0.0.1:9223*' } | ForEach-Object { if ($_.CommandLine -match '--capture-dir\\s+(?:\"([^\"]+)\"|(\\S+))') { $Matches[1]+$Matches[2] } }",
  ].join('\n');
  const dirs = execFileSync('powershell.exe', ['-NoProfile','-Command',command], {
    encoding:'utf8', windowsHide:true, timeout:15000,
  }).split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (dirs.length !== 1) throw Error('找不到唯一的 9223 调试采集器，请先启动 UAT 手动采集并进入工作台');
  return path.resolve(dirs[0]);
}

function routeInfo(request) {
  const url = new URL(request.url());
  if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || request.method() !== 'POST') return;
  const submit = /\/session\/(ses_[\w-]+)\/(?:prompt_async|message)\/?$/.exec(url.pathname);
  if (submit) return { endpoint: 'conversation.submit', sid: submit[1] };
  if (/\/workspace\/[^/]+\/inbox\/?$/.test(url.pathname)) return { endpoint: 'workspace.inbox', sid: url.searchParams.get('sessionId') };
}

async function run() {
  if (process.argv.slice(2).some(arg => !['--forced-fallback', '--check'].includes(arg))) throw Error('invalid option');
  stage = 'preflight';
  captureDir = activeCapture();
  const moduleFile = path.resolve(captureDir, '../../../evals/perf/activity-db.mjs');
  if (!fs.existsSync(moduleFile)) throw Error('采集目录缺少匹配的 activity-db.mjs');
  const { databaseScopes } = await import(pathToFileURL(moduleFile).href);
  const scope = databaseScopes(captureDir, started, Date.now()).at(-1);
  if (scope?.status !== 'readable') throw Error('当前账号的采集数据库未就绪，请进入工作台后再试');
  db = new DatabaseSync(scope.file, { readOnly: true });
  db.prepare('SELECT id FROM part LIMIT 1').get();
  db.prepare('SELECT id FROM message LIMIT 1').get();
  const bytes = fs.readFileSync(sample);
  if (!checkOnly) write('start', { mode, capture: path.basename(captureDir), filename, fileBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), query });
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9223', { timeout: 12000 });
  const pages = browser.contexts().flatMap(ctx => ctx.pages()).filter(p => new URL(p.url()).origin === 'http://127.0.0.1:5173');
  if (pages.length !== 1) throw Error('product-window-count-' + pages.length);
  page = pages[0];
  if (checkOnly) {
    console.log('预检通过：已定位 ' + captureDir + '，数据库、样本及调试页面可用。');
    return 0;
  }
  page.setDefaultTimeout(12000);
  stage = 'open-draft';
  if (new URL(page.url()).hash.includes('product-select')) await page.getByText('进入AI工作台', { exact: true }).click();
  const expand = page.getByRole('button', { name: '展开侧边栏', exact: true });
  if (await expand.count() === 1 && await expand.isVisible()) await expand.click();
  await page.getByTestId('sidebar-new-task').click({ timeout: 30000 });
  const draft = page.getByTestId('draft-workspace-picker');
  await draft.waitFor({ state: 'visible', timeout: 30000 });
  if (/\/session\/ses_/.test(page.url())) throw Error('fresh-draft-unverified');
  const editor = page.locator('[contenteditable=true][data-lexical-editor=true]:visible');
  if ((await editor.innerText()).trim()) throw Error('draft-contains-text');
  const file = page.locator('input[type=file][multiple]');
  await file.waitFor({ state: 'attached' });
  if (await file.count() !== 1) throw Error('file-input-ambiguous');
  stage = 'attach';
  await file.evaluate((input, force) => {
    input.addEventListener('change', () => {
      const original = input.files[0];
      if (!original) return;
      if (force) {
        const transfer = new DataTransfer();
        transfer.items.add(new File([original], original.name, { type: '', lastModified: original.lastModified }));
        input.files = transfer.files;
      }
      input.dataset.replayMime = input.files[0].type;
      input.dataset.replaySize = String(input.files[0].size);
    }, { capture: true, once: true });
  }, forced);
  await file.setInputFiles(sample);
  const mime = await file.getAttribute('data-replay-mime');
  if (Number(await file.getAttribute('data-replay-size')) !== bytes.length || (forced && mime !== '')) throw Error('unexpected-file-input');
  await page.getByText(filename, { exact: true }).first().waitFor({ state: 'visible' });
  write('file-input', { mime, bytes: bytes.length });
  await editor.fill(query);
  const requests = new Map();
  page.on('request', req => {
    const info = routeInfo(req);
    if (!info) return;
    if (info.endpoint === 'conversation.submit') {
      let payload;
      try { payload = req.postDataJSON(); } catch { return; }
      if (!Array.isArray(payload?.parts) || !payload.parts.some(p => p.type === 'text' && p.text?.includes(query))) return;
      if (sid && sid !== info.sid) return;
      sid = info.sid;
      messageID = validId(payload.messageID) ? payload.messageID : null;
      info.parts = payload.parts.map(p => p.type === 'file' ? { type: 'file', mime: p.mime, filenameMatches: p.filename === filename, urlScheme: /^(data|file|https?):/i.exec(p.url)?.[1] || 'other', dataUrlMime: /^data:([^;,]*)[;,]/.exec(p.url)?.[1] } : { type: p.type, chars: typeof p.text === 'string' ? p.text.length : undefined, attachmentMarker: p.text?.includes('[附件文件:') });
      submittedInline = info.parts.some(p => p.type === 'file' && p.filenameMatches && p.mime === octet && p.urlScheme === 'data' && p.dataUrlMime === octet)
        && !info.parts.some(p => p.attachmentMarker);
    }
    requests.set(req, info);
    write('request', { ...info, messageID: info.endpoint === 'conversation.submit' ? messageID : undefined });
  });
  page.on('response', res => {
    const info = requests.get(res.request());
    if (info) write('response', { endpoint: info.endpoint, sessionId: info.sid, status: res.status() });
  });
  page.on('requestfailed', req => {
    const info = requests.get(req);
    if (info) write('request-failed', { endpoint: info.endpoint, sessionId: info.sid, code: /net::[A-Z_]+/.exec(req.failure()?.errorText)?.[0] });
  });
  if (forced) {
    // 捕获真实 FormData，仅拦截当前窗口中含指定样本的单次本地会话 inbox 上传。
    await page.evaluate(({ filename, size }) => {
      const previous = window.fetch;
      window.__excelReplayProbe = { hit: null, previous };
      window.fetch = function(input, init) {
        const url = new URL(typeof input === 'string' ? input : input.url || input.href, location.href);
        const file = init?.body instanceof FormData && init.body.get('file');
        const session = url.searchParams.get('sessionId');
        if (init?.method === 'POST' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
          && /\/workspace\/[^/]+\/inbox$/.test(url.pathname) && /^ses_[\w-]+$/.test(session)
          && file instanceof File && file.name === filename && file.size === size && file.type === '') {
          window.fetch = previous;
          window.__excelReplayProbe.hit = { sessionId: session, httpStatus: 503, fileType: file.type };
          return Promise.resolve(new Response(JSON.stringify({message:'excel replay: simulated inbox failure'}), { status: 503, headers: { 'Content-Type':'application/json' } }));
        }
        return previous.apply(this, arguments);
      };
      window.__excelReplayProbe.wrapper = window.fetch;
    }, { filename, size: bytes.length });
    injected = true;
  }
  stage = 'send';
  await page.getByRole('button', { name: '运行任务', exact: true }).click();
  write('send-click');
  stage = 'wait';
  const deadline = Date.now() + 150000;
  let observedHit, observedUi, terminal;
  while (Date.now() < deadline) {
    if (forced && !observedHit) {
      observedHit = await page.evaluate(() => window.__excelReplayProbe?.hit);
      if (observedHit) { write('simulated-inbox', observedHit); sid ||= observedHit.sessionId; }
    }
    sid ||= /\/session\/(ses_[\w-]+)/.exec(new URL(page.url()).hash)?.[1];
    if (sid) {
      if (db) {
        const row = db.prepare("SELECT id FROM message WHERE session_id=? AND time_created>=? AND json_extract(data,'$.role')='user' AND EXISTS (SELECT 1 FROM part WHERE part.message_id=message.id AND json_extract(part.data,'$.type')='text' AND instr(json_extract(part.data,'$.text'),?)>0) ORDER BY time_created LIMIT 1").get(sid, started, query);
        if (row && (!messageID || messageID === row.id)) {
          messageID = row.id;
          if (forced && !historyFileStored) {
            historyFileStored = Boolean(db.prepare("SELECT 1 FROM part WHERE session_id=? AND message_id=? AND json_extract(data,'$.type')='file' AND json_extract(data,'$.filename')=? AND json_extract(data,'$.mime')=? AND json_extract(data,'$.url') LIKE 'data:application/octet-stream;base64,%' LIMIT 1").get(sid, messageID, filename, octet));
          }
          const last = db.prepare("SELECT json_extract(data,'$.time.completed') AS ended,json_extract(data,'$.finish') AS finish,json_extract(data,'$.error.name') AS errorName,json_extract(data,'$.error.data.statusCode') AS status,instr(json_extract(data,'$.error.data.message'),?)>0 AS mimeError FROM message WHERE session_id=? AND json_extract(data,'$.parentID')=? AND json_extract(data,'$.role')='assistant' ORDER BY time_created DESC,id DESC LIMIT 1").get(unsupportedFileMessage, sid, messageID);
          if (last?.errorName || (last?.ended && last.finish && last.finish !== 'tool-calls')) {
            terminal = { status: last.errorName || last.finish === 'length' ? 'engine-error' : 'engine-completed', finish: last.finish, errorName: last.errorName, httpStatus: last.status, mimeError: Boolean(last.mimeError) };
            break;
          }
        }
      }
    }
    const status = await page.locator('[data-moma-http-status]:visible, [data-error-code]:visible').evaluateAll(els => els[0] ? { httpStatus: els[0].getAttribute('data-moma-http-status'), code: els[0].getAttribute('data-error-code') } : null);
    if (status && !observedUi) { observedUi = status; write('ui-error-card', status); }
    await pause(750);
  }
  const result = { sessionId: sid || null, messageID: messageID || null, ...terminal, status: terminal?.status || 'timed-out', simulatedInbox: Boolean(observedHit) };
  if (forced) {
    result.submittedInline = submittedInline;
    result.historyFileStored = historyFileStored;
    result.reproduced = observedHit?.sessionId === sid && Boolean(sid) && submittedInline && historyFileStored && terminal?.mimeError === true;
    console.log(result.reproduced ? '首轮已复现。留在这个会话，直接发送：质数在数字加密中的作用。' : '首轮未确认 MIME 报错。请保留日志，检查模拟 503、内联文件及引擎终态。');
    if (!result.reproduced) result.condition = 'forced-fallback-not-verified';
  }
  write('end', result);
  console.log(JSON.stringify(result), out);
  return !terminal || result.condition ? 2 : 0;
}
const hardLimit = setTimeout(() => { write('end', { status: 'hard-timeout', stage, sessionId: sid, messageID }); process.exit(2); }, 270000);
let code = 1;
run().then(result => { code = result; }).catch(error => {
  if (stage === 'preflight' || checkOnly) {
    console.error('预检失败，本次未发送消息：' + error.message);
    return;
  }
  write('end', { status: 'driver-error', stage, name: error.name, diagnostic: /^(?:product-window-count-\d+|fresh-draft-unverified|draft-contains-text|file-input-ambiguous|unexpected-file-input|invalid option)$/.test(error.message) ? error.message : undefined, sessionId: sid, messageID });
  console.error('测试驱动在 ' + stage + ' 阶段中止，日志 ' + out);
}).finally(async () => {
  db?.close();
  if (page && injected) await within(() => page.evaluate(() => {
    const probe = window.__excelReplayProbe;
    if (probe && window.fetch === probe.wrapper) window.fetch = probe.previous;
    delete window.__excelReplayProbe;
  }).catch(() => {}), 2000).catch(() => {});
  clearTimeout(hardLimit);
  process.exit(code); // 断开调试连接，保留已启动的 Electron。
});
