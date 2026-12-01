import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute, sep } from "node:path";

const batch = import.meta.dir;
const repo = resolve(process.env.MW_UNIFIED_CLIENT);
const run = await mkdtemp(join(process.env.MW_UNIFIED_EVIDENCE, "run-"));
const fixture = await mkdtemp(join(process.env.MW_UNIFIED_EVIDENCE, "fixture-"));
const workspace = join(fixture, "workspace");
const artifacts = join(run, "workspaces");
const profile = join(fixture, "profile");
for (const dir of [workspace, artifacts, profile]) await mkdir(dir);
const entry = join(repo, "vendor/mobile-coder-runtime/serve.ts");
const binary = process.execPath;
const ps = join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
const version = Bun.spawnSync([binary, entry, "--version"]).stdout.toString().trim();
const workspaceId = "wb-tools";
const auth = "wb-fixture-" + randomUUID();
const hash = (data) => createHash("sha256").update(data).digest("hex");
const sha = file => hash(readFileSync(file));
const noErrors = [{ permission: "websearch", pattern: "*", action: "deny" }];
const requested = new Set(process.argv.slice(2).filter(a=>!a.startsWith("--")));
const inventoryOnly = process.argv.includes("--inventory");
const casesFile = join(batch, "cases.jsonl");
const rows = existsSync(casesFile) ? readFileSync(casesFile,"utf8").trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)) : [];
const cases = rows.filter(c=>requested.size===0 || requested.has(c.case_id));
if(!inventoryOnly && !cases.length) throw Error("No matching test cases");

function writeJson(name, body) {
  writeFileSync(join(run,name),JSON.stringify(body,null,2)+"\n");
}
function emit(stage, fields={}) {
  appendFileSync(join(run,"trace.ndjson"),JSON.stringify({at:Date.now(),stage,...fields})+"\n");
}
function localJoin(root, name) {
  if (typeof name !== "string" || !name || isAbsolute(name)) throw Error("Invalid relative fixture path");
  const target = resolve(root,name);
  const rel = relative(root,target);
  if(!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(".."+sep)) throw Error("Fixture path escaped its case");
  return target;
}
const slashes = text => typeof text==="string" ? text.replace(/\\/g,"/") : text;
function translate(value, vars) {
  if (typeof value === "string") return value.replace(/\{\{([A-Z_]+)\}\}/g,(_,key)=>{
    assert.ok(key in vars, "Unbound variable "+key);
    return vars[key];
  });
  if (Array.isArray(value)) return value.map(v=>translate(v,vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,translate(v,vars)]));
  return value;
}
let current;
const provider = Bun.serve({
  hostname:"127.0.0.1",port:0,idleTimeout:30,
  async fetch(req) {
    const endpoint=new URL(req.url).pathname;
    if(endpoint.startsWith("/pages/")){
      const content = {"/pages/handbook":"港口工作台手册\n回执号=WEB-4237\n最大并发=4\n"}[endpoint];
      emit("site-request", {...current?.key, method:req.method, path:endpoint, status:content ? 200 : 404});
      current?.siteHits.push({path:endpoint,status:content?200:404});
      return new Response(content ?? "Fixture resource absent",{status:content?200:404,headers:{"content-type":"text/plain; charset=utf-8"}});
    }
    if(endpoint!=="/v1/chat/completions" || !current) return new Response(null,{status:404});
    const body=await req.json();
    const selected=current;
    const names=(body.tools??[]).flatMap(t=>t.function?.name?[t.function.name]:[]);
    const next=selected.calls[selected.cursor++];
    const tool=next?.tool;
    const offered = tool ? names.includes(tool) : undefined;
    emit("model-offer", {...selected.key, step:selected.cursor, tool, offered,
      available:names, previousToolReplies:(body.messages??[]).filter(m=>m.role==="tool").map(m=>m.tool_call_id)});
    selected.offers.push(names);
    const base={id:"chat-"+randomUUID(),object:"chat.completion.chunk",created:1,model:body.model};
    let delta={role:"assistant",content:"测试回合结束。"};
    let finish="stop";
    if(next && (offered || next.forceUnavailable)){
      const callId="call_"+selected.key.caseExecutionId.slice(0,8)+"_"+selected.cursor;
      selected.planned.push({callId,tool,args:next.args});
      emit("tool-request", {...selected.key, callId, tool, args:next.args, offered});
      delta={role:"assistant",tool_calls:[{index:0,id:callId,type:"function",
        function:{name:tool,arguments:JSON.stringify(next.args)}}]};
      finish="tool_calls";
    }
    const usage={prompt_tokens:24,completion_tokens:9,total_tokens:33};
    if(!body.stream) return Response.json({...base,object:"chat.completion",choices:[{index:0,message:delta,finish_reason:finish}],usage});
    const frames=[{...base,choices:[{index:0,delta,finish_reason:null}]},
      {...base,choices:[{index:0,delta:{},finish_reason:finish}],usage}];
    return new Response(frames.map(f=>"data: "+JSON.stringify(f)+"\n\n").join("")+"data: [DONE]\n\n",
      {headers:{"content-type":"text/event-stream"}});
  },
});
const modelBase=provider.url.origin+"/v1";
const config={
  model:"fixture/chat",small_model:"fixture/chat",enabled_providers:["fixture"],shell:ps, snapshot:false,
  compaction:{auto:false},
  permission:{"*":"allow",external_directory:"deny",websearch:"deny"},
  agent:{title:{disable:true},summary:{disable:true},build:{permission:{question:"allow"}}},
  provider:{fixture:{npm:"@ai-sdk/openai-compatible",name:"Synthetic model responses",
    options:{baseURL:modelBase,apiKey:"fixture"},models:Object.fromEntries(["chat","gpt-5","gpt-5.4"].map(id=>[id,{name:id,tool_call:true,limit:{context:16000,output:1024}}]))}},
};
const child = Bun.spawn([binary,entry,"serve","--hostname","127.0.0.1","--port","0","--sandbox-workspace-dir",workspace],{
  cwd:workspace,stdout:"pipe",stderr:"pipe",env:{...process.env, HOME:profile,USERPROFILE:profile,
    PATH:join(repo,"apps/desktop/resources/sidecars")+";"+(process.env.PATH??""),
    XDG_CONFIG_HOME:join(fixture,"engine-config"),XDG_DATA_HOME:join(fixture,"engine-data"),
    XDG_CACHE_HOME:join(fixture,"engine-cache"),XDG_STATE_HOME:join(fixture,"engine-state"),
    MOBILE_WORKUAT_PUB_PROC:"1",MOBILE_WORK_PUB_PROC:"",MOBILE_WORK_ENT_PROC:"",MOBILE_WORKUAT_ENT_PROC:"",MOBILEWORK_MC_SDK_COMPAT_CONFIG:"1", MOBILE_CODER_CONFIG_CONTENT:JSON.stringify(config), MOBILE_CODER_CONFIG_DIR:join(fixture,"engine-config"), MOBILE_CODER_TEST_HOME:profile, MOBILE_CODER_LOG_ROOT:join(fixture,"engine-logs"), OPENCODE_CONFIG_CONTENT:JSON.stringify(config),
    OPENCODE_DISABLE_DEFAULT_PLUGINS:"1",OPENCODE_DISABLE_MODELS_FETCH:"1",OPENCODE_DISABLE_PROJECT_CONFIG:"1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS:"1",OPENCODE_DISABLE_CLAUDE_CODE:"1",OPENCODE_DISABLE_AUTOUPDATE:"1",
    OPENCODE_SERVER_USERNAME:"",OPENCODE_SERVER_PASSWORD:""},
});
const errorText = new Response(child.stderr).text();
const startup = (async()=>{
  let text="";
  for await (const chunk of child.stdout){
    text+=Buffer.from(chunk).toString("utf8");
    const match=text.match(/http:\/\/127\.0\.0\.1:\d+/);
    if(match) return match[0];
  }
  throw Error("Engine exited while starting");
})();
const alarm=setTimeout(()=>child.kill(),180000);
let server;
let engine;
let endpoint;
const results=[];
async function request(path,{method="GET",body,key,raw=false,direct=false,timeout=14000}={}){
  const url=new URL((direct?"":"/workspace/"+workspaceId+"/opencode")+path,direct?engine:endpoint);
  url.searchParams.set("directory",workspace);
  const started=Date.now();
  const response=await fetch(url,{method,body:body===undefined ? undefined : JSON.stringify(body),
    headers:{"content-type":"application/json",authorization:"Bearer "+auth},signal:AbortSignal.timeout(timeout)});
  const trace=key ? {...key,path,method,status:response.status,durationMs:Date.now()-started,
    requestId:response.headers.get("x-request-id")??undefined} : null;
  if(trace) emit("http",trace);
  const text=await response.text();
  if(!response.ok) throw Error(method+" "+path+" returned "+response.status+" "+text.slice(0,400));
  return raw ? text : text.trim() ? JSON.parse(text) : null;
}
async function waitForQuestion(id, interaction, key) {
  const until=Date.now()+8000;
  while(Date.now()<until){
    const list=await request("/question",{timeout:3000});
    const question=list.find(q=>q.sessionID===id);
    if(question){
      emit("question-asked",{...key,questionId:question.id,callId:question.tool?.callID,
        assistantMessageId:question.tool?.messageID,options:question.questions?.map(q=>q.options?.map(o=>o.label))});
      const action=interaction.reject?"reject":"reply";
      const receipt=await request("/question/"+question.id+"/"+action,{method:"POST",
        body:interaction.reject?undefined:{answers:interaction.answers},key});
      emit("question-receipt",{...key,questionId:question.id,action,receipt});
      return {id:question.id,callId:question.tool?.callID,action,receipt,questions:question.questions};
    }
    await Bun.sleep(125);
  }
  throw Error("Question request did not appear");
}
async function execute(c) {
  const {case_id:caseId,title, input, expected}=c;
  const caseDir=localJoin(workspace,caseId);
  await mkdir(caseDir);
  const key={caseId,caseExecutionId:randomUUID(),operationId:randomUUID(),workspaceId};
  const vars={CASE:slashes(caseDir),HTTP:provider.url.origin};
  const original=new Map();
  for(const [name,text] of Object.entries(input.files??{})){
    const f=localJoin(caseDir,name);
    await mkdir(dirname(f),{recursive:true});
    writeFileSync(f,text,"utf8");
    original.set(name,sha(f));
  }
  const calls=translate(input.calls??[],vars);
  const modelID=input.model??"chat";
  const session=await request("/session",{method:"POST",body:{title,permission:[...noErrors,...(input.permission??[])]},key,direct:true});
  key.sessionId=session.id;
  current={key,calls,cursor:0,planned:[],offers:[],siteHits:[]};
  const started=Date.now();
  const checks=[];
  const add=(assertion,ok,actual,desired)=>checks.push({assertion,ok:Boolean(ok),actual,expected:desired});
  const eq=(assertion,actual,desired)=>{
    let ok=true; try{assert.deepEqual(actual,desired);}catch{ok=false;}
    add(assertion,ok,actual,desired);
  };
  let messages=[];
  try{
    emit("submission",{...key,title,modelID,prompt:input.prompt});
    const prompt=request("/session/"+session.id+"/message",{method:"POST",body:{agent:"build",model:{providerID:"fixture",modelID},
      parts:[{type:"text",text:input.prompt}]},key,timeout:23000});
    const [done, question] = await Promise.all([prompt,input.question ? waitForQuestion(session.id,input.question,key) : null]);
    messages=await request("/session/"+session.id+"/message",{key});
    const user=messages.find(m=>m.info.role==="user");
    key.messageID=user?.info.id;
    const parts=messages.flatMap(m=>m.parts.filter(p=>p.type==="tool").map(p=>({
      assistantMessageId:m.info.id, callId:p.callID, tool:p.tool,
      status:p.state.status,input:p.state.input,output:p.state.output??p.state.error??"",
      metadata:p.state.metadata,durationMs:p.state.time?.end-p.state.time?.start,
    })));
    parts.forEach(part=>emit("tool-result",{...key,...part}));
    if (expected.sessionStatus) {
      let state;
      const deadline=Date.now()+1800;
      do {
        const statuses=await request("/session/status",{key,timeout:3000});
        assert.ok(statuses && typeof statuses==="object" && !Array.isArray(statuses),"Unexpected session status response");
        state=statuses[session.id]?.type??"idle";
        if(state===expected.sessionStatus)break;
        await Bun.sleep(120);
      } while(Date.now()<deadline);
      emit("session-state",{...key,state,engineFinish:done?.info?.finish});
      eq("session after question cancellation",state,expected.sessionStatus);
    } else {
      eq("terminal turn",done?.info?.finish,"stop");
    }
    add("user message evidence",key.messageID,key.messageID,"present");
    eq("tool count",parts.length,(expected.calls??[]).length);
    for(const [i,wanted] of (expected.calls??[]).entries()){
      const part=parts[i];
      const plan=current.planned[i];
      const label=(i+1)+" "+wanted.tool;
      eq(label+" tool",part?.tool,wanted.tool);
      if(wanted.status)eq(label+" status",part?.status,wanted.status);
      if(part && plan){
        eq(label+" callId",part.callId,plan.callId);
        if(wanted.verifyInput!==false)for(const [k,v] of Object.entries(plan.args))eq(label+" input."+k,part.input?.[k],v);
      }
      const output=slashes(String(part?.output??""));
      for(const needle of wanted.contains??[])add(label+" output contains "+needle,output.includes(needle),output.slice(0,650),needle);
      for(const needle of wanted.excludes??[])add(label+" output omits "+needle,!output.includes(needle),output.slice(0,650),needle);
      if(wanted.match)add(label+" output pattern",new RegExp(wanted.match,"i").test(output),output.slice(0,650),wanted.match);
      if(wanted.exitCode!==undefined)eq(label+" exit code",part?.metadata && Object.hasOwn(part.metadata,"exit") ? part.metadata.exit : part?.metadata?.exitCode,wanted.exitCode);
    }
    for(const tool of expected.unavailable??[])eq("model tool unavailable "+tool,(current.offers[0]??[]).includes(tool),false);
    for(const [name,oracle] of Object.entries(expected.files??{})){
      const f=localJoin(caseDir,name);
      const actual=existsSync(f)?readFileSync(f,"utf8"):null;
      eq("file "+name,oracle.json&&actual!==null?JSON.parse(actual):actual,oracle.json??oracle.text??null);
    }
    for(const name of expected.unchanged??[]){
      const f=localJoin(caseDir,name);
      eq("unchanged "+name,existsSync(f)?sha(f):null,original.get(name));
    }
    for(const name of expected.absent??[])eq("no artifact "+name,existsSync(localJoin(caseDir,name)),false);
    if(expected.siteHits)eq("HTTP site received",current.siteHits,expected.siteHits);
    if(question){
      const part=parts.find(p=>p.tool==="question");
      eq("question API acknowledgement",question.receipt,true);
      eq("question joins actual tool",question.callId,part?.callId);
      const pending=await request("/question",{key});
      eq("question request resolved",pending.some(q=>q.id===question.id),false);
    }
    if(expected.todos){
      const state=await request("/session/"+session.id+"/todo",{key});
      const normalized=state.map(t=>({content:t.content,status:t.status,priority:t.priority}));
      eq("persisted todos",normalized,expected.todos);
    }
    if(expected.settleAbsent){
      await Bun.sleep(expected.settleAbsent.ms);
      eq("no delayed artifact "+expected.settleAbsent.path,existsSync(localJoin(caseDir,expected.settleAbsent.path)),false);
    }
    const verifyFiles=new Set([...original.keys(),...Object.keys(expected.files??{})]);
    for(const name of verifyFiles){
      const f=localJoin(caseDir,name);
      if(!existsSync(f))continue;
      const dest=localJoin(artifacts,caseId+"/"+name);
      await mkdir(dirname(dest),{recursive:true});
      await copyFile(f,dest);
      emit("file-evidence",{...key,relativePath:name,sha256:sha(f),bytes:readFileSync(f).length});
    }
    const record={...key,title,passed:checks.every(x=>x.ok),durationMs:Date.now()-started,tools:parts,checks};
    emit("case-result",{...key,passed:record.passed,durationMs:record.durationMs,failed:checks.filter(x=>!x.ok).map(x=>x.assertion)});
    return record;
  }catch(error){
    emit("case-error",{...key,error:String(error.message)});
    try{await request("/session/"+session.id+"/abort",{method:"POST",timeout:1800});}catch{}
    return {...key,title,passed:false,error:String(error.message),durationMs:Date.now()-started,checks};
  }finally{current=undefined;}
}
try {
  engine=await startup;
  const ident=await (await fetch(engine+"/mc-sdk/identity")).json();
  assert.equal(ident.engine,"@mobile-coder/engine");
  writeJson("target-engine.json",{...ident,repo,version});
  const ids=await request("/experimental/tool/ids",{direct:true});
  const inventory={version,registered:ids,models:{}};
  for(const model of ["chat","gpt-5","gpt-5.4"]){
    const list=await request("/experimental/tool?provider=fixture&model="+model,{direct:true});
    inventory.models[model]=list.map(t=>({id:t.id,parameters:t.parameters,shell:t.id==="bash"?t.description.match(/^Be aware:.*$/mi)?.[0]:undefined}));
  }
  writeJson("tool-inventory.json",inventory);
  console.log(JSON.stringify({run,version,models:Object.fromEntries(Object.entries(inventory.models).map(([k,v])=>[k,v.map(t=>t.id)])),
    shell:inventory.models.chat.find(t=>t.id==="bash")?.shell}));
  if(!inventoryOnly){
    const isolation={OPENWORK_DATA_DIR:"service-data",OPENWORK_TOKEN_STORE:"service-tokens.json",OPENWORK_RUNTIME_DB:"service.sqlite",
      MOBILEWORK_SKILL_POLICY_PATH:"skill-policy.json",MOBILEWORK_SKILLS_DIR:"skills",MOBILEWORK_SKILLS_ENABLED_DIR:"skills-enabled"};
    for(const [key,file] of Object.entries(isolation))process.env[key]=join(fixture,file);
    process.env.MW_KANBAN_ENABLED="0";
    const {startServer}=await import((await import("node:url")).pathToFileURL(join(repo,"apps/server/src/server.ts")).href);
    server=await startServer({host:"127.0.0.1",port:0,token:auth,hostToken:auth+"-admin",
      configPath:join(fixture,"server-config.json"),corsOrigins:[],workspaces:[{id:workspaceId,name:"Workbench fixture",
        path:workspace,preset:"starter",workspaceType:"local",baseUrl:engine}],authorizedRoots:[workspace],
      readOnly:false,startedAt:Date.now(),tokenSource:"cli",hostTokenSource:"cli",logFormat:"pretty",logRequests:false});
    endpoint="http://127.0.0.1:"+server.port;
    for(const c of cases){
      let result;
      try{result=await execute(c);}
      catch(error){result={caseId:c.case_id,title:c.title,passed:false,error:String(error.message)};}
      results.push(result);
      console.log(JSON.stringify({caseId:result.caseId,passed:result.passed,durationMs:result.durationMs,
        fail:result.checks?.filter(x=>!x.ok).map(x=>x.assertion),error:result.error}));
      writeJson("results.json",{version,passed:results.filter(r=>r.passed).length,total:results.length,results});
    }
    if(results.some(r=>!r.passed)) process.exitCode=1;
  }
}finally{
  clearTimeout(alarm);
  await server?.stop();
  child.kill();
  await child.exited;
  await provider.stop(true);
  const stderr=await errorText;
  if(stderr)writeFileSync(join(run,"engine-stderr.log"),stderr);
  const realBatch=await realpath(process.env.MW_UNIFIED_EVIDENCE);
  const realFixture=await realpath(fixture);
  if(dirname(realFixture)!==realBatch)throw Error("Temporary fixture escaped the batch directory");
  try{await rm(realFixture,{recursive:true,force:true,maxRetries:4,retryDelay:230});}
  catch(error){emit("cleanup-failed",{code:error.code,path:realFixture});}
}