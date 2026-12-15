'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createReadCache}=require('../tools/audit-read-cache.cjs');
function route(url, {method='GET',status=200,fetch=async()=>{},observe=async()=>{}}={}) {
  const calls={fetch:0,continue:0,abort:0,fulfilled:[]};
  return {calls,request:()=>({method:()=>method,url:()=>url}),
    fetch:async()=>{throw new Error('Le cache ne doit pas sortir du navigateur pour effectuer une requête.');},
    continue:async()=>{calls.continue++;if(method==='GET'){calls.fetch++;await fetch();await observe({request:()=>({method:()=>method,url:()=>url}),url:()=>url,status:()=>status,headers:()=>({'content-type':'application/json','content-encoding':'gzip','set-cookie':'ephemeral'}),body:async()=>Buffer.from('{"ok":true}')});}},
    abort:async()=>{calls.abort++;},fulfill:async response=>{calls.fulfilled.push(response);}};
}
test('audit cache deduplicates concurrent GETs and never replays a POST or a cookie',async()=>{
  const cache=createReadCache({wait:async()=>{}});
  const a=route('https://vimtails.com/track-api/api/modules/1/exercises',{observe:cache.observe});
  const b=route('https://vimtails.com/track-api/api/modules/1/exercises',{observe:cache.observe});
  await Promise.all([cache.handle(a),cache.handle(b)]);
  assert.equal(a.calls.fetch+b.calls.fetch,1);
  assert.equal(cache.stats.hits,1);
  assert.equal(b.calls.fulfilled[0].headers['set-cookie'],undefined);
  assert.equal(b.calls.fulfilled[0].headers['content-encoding'],undefined);
  const post=route('https://vimtails.com/track-api/api/exercises/1/start',{method:'POST'});
  await cache.handle(post);await cache.handle(post);
  assert.equal(post.calls.fetch,0);assert.equal(post.calls.continue,2);
});
test('audit cache preserves native cold reads and invalidates progress after starting an activity',async()=>{
  const cache=createReadCache({wait:async()=>{}});let active=0,max=0;
  const fetch=async()=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,5));active--;};
  const a=route('https://vimtails.com/track-api/api/exercises/1/progress',{fetch,observe:cache.observe});
  const b=route('https://vimtails.com/track-api/api/exercises/2/progress',{fetch,observe:cache.observe});
  await Promise.all([cache.handle(a),cache.handle(b)]);assert.equal(max,2);
  cache.invalidateProgress();await cache.handle(a);
  assert.equal(a.calls.fetch,2);assert.equal(cache.stats.invalidations,2);
  await cache.handle(b);
  cache.invalidateProgress('1');await cache.handle(a);await cache.handle(b);
  assert.equal(a.calls.fetch,3);assert.equal(b.calls.fetch,2);
});
test('first 429 aborts pending audit reads without retries',async()=>{
  const limits=[];const cache=createReadCache({wait:async()=>{},onLimit:r=>limits.push(r)});
  const a=route('https://vimtails.com/track-api/api/modules/1/exercises',{status:429,observe:cache.observe});
  const b=route('https://vimtails.com/track-api/api/modules/2/exercises',{observe:cache.observe});
  await cache.handle(a);await cache.handle(b);
  assert.equal(limits.length,1);assert.equal(a.calls.fetch,1);assert.equal(b.calls.fetch,0);
  assert.equal(a.calls.continue,1);assert.equal(b.calls.abort,1);
});
test('requests cancelled by a destroyed page component do not stall the audit queue',async()=>{
  const errors=[];const cache=createReadCache({wait:async()=>{},onError:error=>errors.push(error.message)});
  const cancelled=route('https://vimtails.com/track-api/api/exercises/1/progress');
  const original=cancelled.request;
  cancelled.request=()=>({...original(),failure:()=>({errorText:'net::ERR_ABORTED'})});
  const next=route('https://vimtails.com/track-api/api/exercises/2/progress',{observe:cache.observe});
  await Promise.all([cache.handle(cancelled),cache.handle(next)]);
  await cache.idle();
  assert.equal(cancelled.calls.continue,0);assert.equal(next.calls.continue,1);assert.deepEqual(errors,[]);
});
