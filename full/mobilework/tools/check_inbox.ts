/**
 * 用随包样本验证指定源码的本地文件入库接口。
 * 运行方式：bun tools/check_inbox.ts "指定源码的 client 目录"
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const datasetRoot = fileURLToPath(new URL("../", import.meta.url));
const repoArg = process.argv[2];
if (!repoArg) throw new Error("请传入包含 apps/server/src/server.ts 的源码目录");
const repo = resolve(repoArg);
const runs = process.env.MW_UNIFIED_EVIDENCE ?? join(datasetRoot, "runs");
await mkdir(runs, { recursive: true });
const runRoot = await mkdtemp(join(runs, "inbox-"));
const evidencePath = join(runRoot, "requests.ndjson");
const workspace = join(runRoot, "workspace");
await mkdir(workspace);

process.env.OPENWORK_DATA_DIR = join(runRoot, "server-data");
process.env.MOBILEWORK_CURRENT_ACCOUNT_PATH = join(runRoot, "current-account.json");
process.env.MOBILEWORK_SKILLS_DIR = join(runRoot, "skills");
process.env.MOBILEWORK_SKILLS_ENABLED_DIR = join(runRoot, "skills-enabled");
process.env.MOBILEWORK_KNOWLEDGE_DIR = join(runRoot, "knowledge");
process.env.MOBILEWORK_ENV_NAME = "qa";
process.env.OPENWORK_INBOX_ENABLED = "1";
process.env.MOBILEWORK_INBOX_MAX_BYTES = "200000000";
process.env.MW_REPORT_PLUGIN_ENABLED = "false";
const { startServer } = await import(pathToFileURL(join(repo, "apps/server/src/server.ts")).href);
const plugins = join(repo, "apps/server/src/mobilecoder-plugins");
const { MobileWorkFileReader } = await import(pathToFileURL(join(plugins, "mobilework-file-reader.ts")).href);
const reader = (await MobileWorkFileReader()).tool.read_document;
const workspaceId = "qa-dataset";
const token = randomUUID();
const server = await startServer({
  host: "127.0.0.1",
  port: 0,
  token,
  hostToken: randomUUID(),
  corsOrigins: [],
  workspaces: [{ id: workspaceId, name: "QA dataset", path: workspace, preset: "starter", workspaceType: "local" }],
  authorizedRoots: [workspace],
  readOnly: false,
  startedAt: Date.now(),
  tokenSource: "cli",
  hostTokenSource: "cli",
  logFormat: "pretty",
  logRequests: false,
});

type Case = { case_id: string; input: { files: string[] } };
const rows = (await readFile(join(datasetRoot, "01-files/cases.jsonl"), "utf8")).trim()
  .split(/\r?\n/).map(line => JSON.parse(line) as Case);
const byId = new Map(rows.map(row => [row.case_id, row]));
const auth = { Authorization: "Bearer " + token, Connection: "close" };
const base = "http://127.0.0.1:" + server.port + "/workspace/" + workspaceId;
let passed = 0;
let failed = 0;

function child(root: string, input: string) {
  const full = resolve(root, input);
  const local = relative(root, full);
  assert.ok(local && !isAbsolute(local) && local !== ".." && !local.startsWith(".." + (process.platform === "win32" ? "\\" : "/")),
            "路径必须位于测试目录中");
  return full;
}

async function check(
  id: string, run: (fact: Record<string, unknown>) => Promise<void>, scope = "server-file-transport",
) {
  const fact: Record<string, unknown> = {
    caseId: id,
    scope,
    caseExecutionId: randomUUID(),
    startedAt: new Date().toISOString(),
  };
  const start = performance.now();
  try {
    await run(fact);
    fact.status = "passed";
    passed++;
  } catch (error) {
    failed++;
    fact.status = "failed";
    fact.reason = error instanceof Error ? error.message.slice(0, 250) : String(error);
  } finally {
    fact.durationMs = Math.round(performance.now() - start);
    await appendFile(evidencePath, JSON.stringify(fact) + "\n", "utf8");
    console.log(id, fact.status, fact.httpStatus ?? "");
  }
}

async function post(form: FormData) {
  return fetch(base + "/inbox?sessionId=qa-session", { method: "POST", body: form, headers: auth });
}

async function store(fact: Record<string, unknown>, fixture: string, expected: number) {
  const content = await readFile(child(datasetRoot, fixture));
  const form = new FormData();
  form.append("file", new File([content], basename(fixture)));
  if (fact.caseId === "FIL-39") form.set("path", "empty.txt");
  const response = await post(form);
  const info = await response.json();
  fact.httpStatus = response.status;
  fact.bytes = content.length;
  fact.causeCode = info.causeCode;
  assert.equal(response.status, expected, "入库接口状态");
  if (expected === 400) {
    assert.equal(info.causeCode, "invalid_path");
    return null;
  }
  if (expected === 413) {
    assert.equal(info.causeCode, "file_too_large");
    assert.equal(info.details.maxBytes, 64);
    assert.equal(info.details.size, content.length);
    return null;
  }
  assert.equal(info.ok, true);
  assert.equal(info.bytes, content.length);
  const path = child(workspace, info.path);
  assert.deepEqual(await readFile(path), content, "落盘字节应一致");
  return path;
}

function inputs(id: string) {
  const found = byId.get(id);
  assert.ok(found, "未知用例编号 " + id);
  return found.input.files;
}

const uploaded = new Map<string, string>();
const toolContext = { directory: workspace, worktree: workspace, sessionID: "qa-session" };

function testPath(id: string) {
  const filename = uploaded.get(id);
  assert.ok(filename, "找不到本轮落盘样本 " + id);
  return filename;
}

async function parse(id: string, options: Record<string, unknown> = {}) {
  return reader.execute({ file_path: testPath(id), ...options }, toolContext);
}

try {
  const transportIds = [
    "FIL-01", "FIL-02", "FIL-03", "FIL-04", "FIL-05", "FIL-06", "FIL-07",
    "FIL-08", "FIL-09", "FIL-10", "FIL-11", "FIL-12", "FIL-13", "FIL-14",
    "FIL-15", "FIL-17", "FIL-18", "FIL-19", "FIL-20", "FIL-23",
    "FIL-25", "FIL-26", "FIL-27", "FIL-39",
  ];
  await check("FIL-16", async fact => {
    await store(fact, inputs("FIL-16")[0], 400);
  });
  for (const id of transportIds) await check(id, async fact => {
    const saved = await store(fact, inputs(id)[0], 200);
    assert.ok(saved);
    uploaded.set(id, saved);
  });
  await check("FIL-22", async fact => {
    const [first, second] = inputs("FIL-22");
    const original = await store(fact, first, 200);
    const renamed = await store(fact, second, 200);
    assert.ok(original && renamed);
    assert.equal(basename(original), "report.txt");
    assert.equal(basename(renamed), "report (1).txt");
    assert.ok((await readFile(original, "utf8")).includes("NAME-A-135"));
    fact.publications = 2;
  });

  process.env.MOBILEWORK_INBOX_MAX_BYTES = "64";
  for (const id of ["FIL-28", "FIL-29", "FIL-30"]) await check(id, async fact => {
    const expected = id === "FIL-30" ? 413 : 200;
    await store(fact, inputs(id)[0], expected);
    if (expected === 413) {
      const listed = await readdir(join(workspace, ".mobilework", "inbox", "qa-session"));
      assert.ok(!listed.includes("size-65.txt"));
    }
  });
  await check("FIL-34", async fact => {
    const inbox = join(workspace, ".mobilework", "inbox", "qa-session");
    const before = (await readdir(inbox)).sort();
    const form = new FormData();
    form.set("note", "QA 请求省略文件字段");
    const response = await post(form);
    const info = await response.json();
    fact.httpStatus = response.status;
    fact.causeCode = info.causeCode;
    assert.equal(response.status, 400);
    assert.equal(info.causeCode, "file_required");
    assert.deepEqual((await readdir(inbox)).sort(), before);
  });
  await check("FIL-38", async fact => {
    const fixture = inputs("FIL-38")[0];
    const fileName = basename(fixture);
    const bytes = await readFile(child(datasetRoot, fixture));
    await writeFile(join(workspace, fileName), bytes, { flag: "wx" });
    const query = "?path=" + encodeURIComponent(fileName);
    const content = await fetch(base + "/files/content" + query, { headers: auth });
    const info = await content.json();
    fact.httpStatus = content.status;
    fact.causeCode = info.causeCode;
    assert.equal(content.status, 413);
    assert.equal(info.causeCode, "file_too_large");
    const raw = await fetch(base + "/files/raw" + query, { headers: auth });
    assert.equal(raw.status, 200);
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), bytes);
    fact.rawHttpStatus = raw.status;
    fact.bytes = bytes.length;
  });

  const documentChecks = [
    ["FIL-06", async () => {
      const rows = await parse("FIL-06", { sheet_name: "清单" });
      assert.ok(rows.includes("120") && rows.includes("80"));
      assert.ok((await parse("FIL-06", { sheet_name: "配额" })).includes("350"));
    }],
    ["FIL-07", async () => {
      const report = await parse("FIL-07");
      assert.ok(["南区 A3", "黎明", "24"].every(value => report.includes(value)));
    }],
    ["FIL-08", async () => {
      const report = await parse("FIL-08", { start_page: 2, end_page: 2 });
      assert.match(report, /REG-4691/);
      assert.match(report, /72/);
      assert.doesNotMatch(report, /REG-1303|REG-8532/);
    }],
    ["FIL-09", async () => {
      assert.match(await parse("FIL-09"), /未提取到文本|无文本|无有效文本/);
    }],
    ["FIL-10", async () => {
      const report = await parse("FIL-10", { start_page: 3, end_page: 3 });
      assert.ok(report.includes("顾晨") && report.includes("SLIDE-6302"));
      assert.doesNotMatch(report, /汇总合同状态/);
    }],
    ["FIL-19", async () => {
      const report = await parse("FIL-19");
      assert.match(report, /LONG-START-021/);
      assert.match(report, /已截断至前 500000 字符/);
      assert.doesNotMatch(report, /LONG-END-845/);
    }],
    ["FIL-20", async () => {
      const first = await parse("FIL-20", { start_page: 1, end_page: 3 });
      const last = await parse("FIL-20", { start_page: 10, end_page: 12 });
      assert.match(first, /P03/);
      assert.doesNotMatch(first, /PDF-END-912/);
      assert.match(last, /P10/);
      assert.match(last, /PDF-END-912/);
    }],
    ["FIL-25", async () => {
      assert.match(await parse("FIL-25"), /解析失败|未提取到文本/);
    }],
    ["FIL-26", async () => {
      assert.match(await parse("FIL-26"), /解析失败/);
    }],
    ["FIL-27", async () => {
      assert.match(await parse("FIL-27"), /不支持的文件格式/);
    }],
  ] as const;
  for (const [id, confirm] of documentChecks) await check(id, async () => {
    await confirm();
  }, "document-tool");
} finally {
  await server.stop(true);
}
console.log("文件检查通过", passed, "失败", failed);
console.log("证据文件", evidencePath);
if (failed) process.exitCode = 1;