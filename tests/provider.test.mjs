import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const ext = new URL('../extension/', import.meta.url);
const origin = 'chrome-extension://extension-test/';
const page = {id:'extension-test',tab:{id:4},frameId:0,documentId:'a',url:'https://example.test/article'};
const options = {id:page.id,tab:{id:9},frameId:0,url:origin+'options.html'};
const segments = [{id:'p1.u1',texts:['Read ', 'release notes', '.']}, {id:'p2.u1',texts:['Next step.']}];
const key = 'fixture-'+randomUUID();

function completions(rows, finish = 'stop') {
  return Response.json({choices:[{finish_reason:finish,message:{content:JSON.stringify({segments:rows})}}]});
}

function worker(initial = {}, handler = async () => completions([]), clock = {}) {
  const values = {...initial};
  const calls = [], notices = [];
  let locked = false;
  let listener;
  const chrome = {
    runtime:{id:page.id,getURL:p=>origin+p,openOptionsPage:async()=>{},onMessage:{addListener:fn=>{listener=fn;}}},
    tabs:{query:async()=>[page.tab],sendMessage:async(id, message)=>{notices.push({id,message});}},
    permissions:{contains:async ({origins})=>!origins[0].includes("deny.example")},
    storage:{local:{
      setAccessLevel:async ({accessLevel})=>{locked=accessLevel==='TRUSTED_CONTEXTS';},
      get:async defaults=>{assert.ok(locked,'storage read before access control');return {...defaults,...values};},
      set:async updates=>{assert.ok(locked,'storage write before access control');Object.assign(values,updates);}
    }}
  };
  const ctx=vm.createContext({chrome,AbortController,URL,Date,setTimeout:clock.setTimeout??setTimeout,
    clearTimeout:clock.clearTimeout??clearTimeout,
    fetch:async(url, init)=>{calls.push({url,init});return handler(url,init);},
    importScripts:(...names)=>names.forEach(load)});
  function load(name) {vm.runInContext(fs.readFileSync(new URL(name,ext),'utf8'),ctx,{filename:name});}
  load('background.js');
  const send=(message,sender=page)=>new Promise(resolve=>{
    if(listener(message,sender,value=>resolve(structuredClone(value)))!==true) resolve(undefined);
  });
  const start=(revision=1,runId='r1',sender=page,items=segments)=>send({
    type:'translate',provider:'deepseek',revision,runId,segments:items
  },sender);
  return {send,start,calls,notices,values};
}

test('old demo profiles migrate, extension messages expose only configuration metadata', async()=>{
  const w=worker({enabled:true,preferred:'chinese'});
  assert.deepEqual(await w.send({type:'getSettings'}),{enabled:true,provider:'demo',preferred:'chinese',hasKey:false,includeInterface:false,expertId:"general",revision:0});
  assert.equal((await w.send({type:'saveKey',key})).error,'config');
  const saved=await w.send({type:'saveKey',key},options);
  assert.deepEqual(saved,{enabled:true,provider:'deepseek',preferred:'chinese',hasKey:true,includeInterface:false,expertId:"general",revision:1});
  assert.deepEqual(await w.send({type:'getSettings'}),saved);
  await w.send({type:'setEnabled',enabled:true},options);
  assert.equal((await w.send({type:'setEnabled',enabled:false},options)).hasKey,true);
  const empty=await w.send({type:'clearKey'},options);
  assert.deepEqual(empty,{enabled:false,provider:'deepseek',preferred:'chinese',hasKey:false,includeInterface:false,expertId:"general",revision:4});
  assert(!JSON.stringify(w.values).includes(key));
  assert.equal((await w.start(4)).error,'missing-key');
  assert.equal(w.calls.length,0);
  assert(!JSON.stringify(w.notices).includes(key));
});

test('one fixed DeepSeek request reconstructs reordered segments and suppresses duplicate fragments',async()=>{
  const w=worker({},async()=>completions([
    {id:'p2.u1.s1',text:'继续。'},{id:'p1.u1.s2',text:'说明'},{id:'p1.u1.s2',text:'说明'},
    {id:'p1.u1.s1',text:'阅读'},{id:'p1.u1.s3',text:'。'},{id:'invented',text:'ignore'}]));
  await w.send({type:'saveKey',key},options);
  assert.deepEqual(await w.start(),{segments:[{id:'p2.u1',texts:['继续。']}]});
  const [{url,init}] = w.calls;
  assert.equal(url,'https://api.deepseek.com/chat/completions');
  assert.equal(init.method,'POST');
  assert.equal(init.redirect,'error');
  assert.equal(init.headers.Authorization,'Bearer '+key);
  const body=JSON.parse(init.body);
  assert.equal(body.model,'deepseek-flash');
  assert.equal(body.stream,false);
  assert.equal(body.thinking.type,'disabled');
  assert.equal(body.response_format.type,'json_object');
  const input=JSON.parse(body.messages.find(m=>m.role==='user').content);
  assert.deepEqual(input.segments.map(item=>item.text),['Read ','release notes','.','Next step.']);
  assert(!init.body.includes(page.url));
  assert(!init.body.includes(key));
});

test('HTTP errors, empty JSON output, truncation and network failures have recoverable codes',async()=>{
  let reply;
  const w=worker({},async()=>reply());
  await w.send({type:'saveKey',key},options);
  for(const [status, code] of [[401,'auth'],[402,'balance'],[429,'rate-limit'],[503,'service'],[400,'config'],[422,'config']]){
    reply=()=>new Response(null,{status});
    assert.equal((await w.start()).error,code);
  }
  reply=()=>Response.json({choices:[{finish_reason:'stop',message:{content:'   '}}]});
  assert.equal((await w.start()).error,'format');
  reply=()=>completions([],'length');
  assert.equal((await w.start()).error,'format');
  reply=()=>{throw new TypeError('network exception');};
  assert.equal((await w.start()).error,'network');
  assert.equal((await w.start(0)).error,'changed');
  assert.equal((await w.start(1,'oversize',page,[{id:'p1',texts:['x'.repeat(2001)]}])).error,'format');
});

function heldFetch() {
  let announced;
  const started = new Promise(resolve=>{announced=resolve;});
  const handler=async(url,{signal})=>{
    announced();
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
  };
  return {started,handler};
}

test('cancel is scoped to the sending document, overlapping duplicates make a single request',async()=>{
  const {handler,started}=heldFetch();
  const w=worker({},handler);
  await w.send({type:'saveKey',key},options);
  const first=w.start();
  await started;
  const duplicate=w.start();
  await w.send({type:'cancel',runId:'r1'},{...page,documentId:'other'});
  assert.equal(w.calls[0].init.signal.aborted,false);
  await w.send({type:'cancel',runId:'r1'});
  assert.equal((await first).error,'cancelled');
  assert.equal((await duplicate).error,'cancelled');
  assert.equal(w.calls.length,1);
});

test('config changes abort live calls; a new request with the old revision cannot spend',async()=>{
  const {handler,started}=heldFetch();
  const w=worker({},handler);
  await w.send({type:'saveKey',key},options);
  const first=w.start();
  await started;
  await w.send({type:'clearKey'},options);
  assert.equal((await first).error,'changed');
  assert.equal((await w.start(1,'r2')).error,'changed');
  assert.equal(w.calls.length,1);
});

test('timeout aborts the HTTP request at the 25s budget',async()=>{
  const {handler,started}=heldFetch();
  const timers=new Map();
  const w=worker({},handler,{setTimeout:(fn,ms)=>{timers.set(ms,fn);return ms;},clearTimeout:ms=>timers.delete(ms)});
  await w.send({type:'saveKey',key},options);
  const request=w.start();
  await started;
  assert.equal(typeof timers.get(25000),'function');
  timers.get(25000)();
  assert.equal((await request).error,'timeout');
});

test('cancel arriving before translate also suppresses the delayed start',async()=>{
  const w=worker();
  await w.send({type:'saveKey',key},options);
  await w.send({type:'cancel',runId:'retired'});
  assert.equal((await w.start(1,'retired')).error,'cancelled');
  assert.equal(w.calls.length,0);
});

test('a stale revision cannot interrupt a valid in-flight translation',async()=>{
  const {handler,started}=heldFetch();
  const w=worker({},handler);
  await w.send({type:'saveKey',key},options);
  const current=w.start(1,'current');
  await started;
  assert.equal((await w.start(0,'expired')).error,'changed');
  try {
    assert.equal(w.calls[0].init.signal.aborted,false);
  } finally {
    await w.send({type:'cancel',runId:'current'});
    await current;
  }
});

test('only the settings page can change translation scope; the preference survives a worker restart', async () => {
  const w = worker({enabled: true, preferred: 'chinese', apiKey: key});
  const update = {type: 'setIncludeInterface', enabled: true};
  assert.equal((await w.send(update)).error, 'config');
  assert.equal((await w.send({...update, enabled: 'true'}, options)).error, 'config');
  assert.equal((await w.send({type: 'getSettings'})).revision, 0);

  const changed = await w.send(update, options);
  assert.deepEqual(changed, {
    enabled: true, preferred: 'chinese', provider: 'demo', hasKey: true, includeInterface: true, expertId: "general", revision: 1
  });
  assert.equal(w.values.apiKey, key);
  assert.equal((await w.send(update, options)).revision, 1);
  assert.equal(w.notices.length, 1);
  assert.deepEqual(structuredClone(w.notices[0].message), {type: 'configChanged', revision: 1});

  const restarted = worker(w.values);
  assert.deepEqual(await restarted.send({type: 'getSettings'}), changed);
  assert.equal((await restarted.send({type: 'setEnabled', enabled: false}, options)).includeInterface, true);
  assert.equal((await restarted.send({type: 'saveKey', key}, options)).includeInterface, true);
  assert.equal((await restarted.send({type: 'setPreferred', mode: 'bilingual'})).includeInterface, true);
  assert.equal((await restarted.send({type: 'clearKey'}, options)).includeInterface, true);
  const restricted = await restarted.send({...update, enabled: false}, options);
  assert.equal(restricted.includeInterface, false);
  assert.equal(restricted.provider, 'deepseek');
});

test('changing scope aborts in-flight translations and invalidates their configuration revision', async () => {
  const {handler, started} = heldFetch();
  const w = worker({provider: 'deepseek', apiKey: key, revision: 1}, handler);
  const current = w.start();
  await started;
  try {
    assert.equal((await w.send({type: 'setIncludeInterface', enabled: true}, options)).revision, 2);
    assert.deepEqual(await current, {error: 'changed'});
  } finally {
    await w.send({type: 'cancel', runId: 'r1'});
  }
  assert.equal((await w.start(1, 'stale')).error, 'changed');
  assert.equal(w.calls.length, 1);
});

test('expert terms are restored locally and changed markers cannot leak to the page', async()=>{
  const text = 'Zero trust architecture requires least privilege.';
  const batch = [{id:'p1',texts:[text]}];
  let omit = false;
  const w = worker({apiKey:key,revision:1}, async (_url, init)=>{
    const payload = JSON.parse(JSON.parse(init.body).messages[1].content);
    const markers = Object.keys(payload.terminology);
    assert.deepEqual(Object.values(payload.terminology).map(term=>term.target), ['零信任架构','最小权限']);
    assert(!payload.segments[0].text.includes('least privilege'));
    return completions([{id:'p1.s1',text:omit ? '术语丢失。' : markers[0]+'要求'+markers[1]+'。'}]);
  });
  assert.equal((await w.send({type:'setExpert',id:'security'},options)).expertId,'security');
  assert.deepEqual(await w.start(2,'ok',page,batch),{segments:[{id:'p1',texts:['零信任架构要求最小权限。']}]});
  omit = true;
  assert.equal((await w.start(2,'missing',page,batch)).error,'format');
  assert.equal((await w.start(1,'old',page,batch)).error,'changed');
});

test('crypto and aerospace presets normalize hyphens and match longer whole terms', async()=>{
  const examples = [
    ['crypto','Proof-of-Stake: the BEST FIXED APY and total liquidity. Stakeholder.', ['权益证明','最高固定年化收益率','总流动性'],'Stakeholder'],
    ['aerospace','The spacecraft reached a low-Earth orbit, then reported perigee.', ['航天器','近地轨道','近地点'],null],
  ];
  for (const [id, source, targets, preserved] of examples) {
    const w = worker({apiKey:key,expertId:id,revision:1}, async (_url, init)=>{
      const payload = JSON.parse(JSON.parse(init.body).messages[1].content);
      assert.deepEqual(Object.values(payload.terminology).map(term=>term.target), targets);
      if (preserved) assert(payload.segments[0].text.includes(preserved));
      return completions([{id:'p1.s1',text:Object.keys(payload.terminology).join('、')}]);
    });
    const batch = [{id:'p1',texts:[source]}];
    assert.deepEqual(await w.start(1,'sample',page,batch),{segments:[{id:'p1',texts:[targets.join('、')]}]});
  }
});

test('model profiles migrate the DeepSeek key and isolate credentials by origin', async () => {
  const w = worker({apiKey:key, revision:1});
  const initial = await w.send({type:'getModels'}, options);
  assert.equal(initial.activeId, 'legacy');
  assert.equal(initial.profiles[0].model, 'deepseek-flash');
  assert.equal(initial.profiles[0].hasKey, true);
  assert(!JSON.stringify(initial).includes(key));
  const draft = {name:'Relay',provider:'openai',baseUrl:'https://relay.example/v1/chat/completions/',model:'manual-id',key:''};
  assert.equal((await w.send({type:'saveModel',id:'legacy',draft},options)).error,'missing-key');
  assert.equal((await w.send({type:'saveModel',draft})).error,'config');
  const saved = await w.send({type:'saveModel',draft:{...draft,key:'relay-secret'}},options);
  assert.equal(saved.profiles.find(model => model.id === saved.activeId).baseUrl,'https://relay.example/v1');
  assert(!JSON.stringify(saved).includes('relay-secret'));
  assert.equal(w.values.apiKey,null);
  assert.equal((await w.send({type:'getSettings'})).provider,'openai');
  const switched = await w.send({type:'setModel',id:'legacy'},options);
  assert.equal(switched.activeId,'legacy');
  assert.equal((await w.send({type:'getSettings'})).provider,'deepseek');
});

test('connection test checks permission before sending a fixed sample without saving the draft', async () => {
  const w = worker({}, async () => completions([{id:'probe.s1',text:'连接正常。'}]));
  const draft = {name:'GLM',provider:'glm',baseUrl:'https://open.bigmodel.cn/api/paas/v4',model:'glm-5.3-flash',key};
  assert.equal((await w.send({type:'testModel',draft})).error,'config');
  assert.equal((await w.send({type:'testModel',draft:{...draft,baseUrl:'https://deny.example'}},options)).error,'permission');
  assert.equal(w.calls.length,0);
  assert.deepEqual(await w.send({type:'testModel',draft},options),{ok:true});
  assert.equal(w.calls[0].url,'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  assert.equal(JSON.parse(w.calls[0].init.body).model,'glm-5.3-flash');
  assert.equal(w.values.modelProfiles,undefined);
});
