'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {trustedUrl,ensureAuthenticated}=require('../app/authentication.cjs');
const credentials={username:'fixture@example.test',password:'private-fixture-password',enabled:true};
const form={kind:'password',user:{selector:'input',index:0},password:{selector:'input',index:1},submit:{selector:'button',index:0},formAction:'https://user.7speaking.com/login'};
test('credentials may only be sent to HTTPS first-party login hosts and the known Microsoft authority',()=>{
  assert.ok(trustedUrl('https://compte.groupe-voltaire.fr/login','voltaire',{login:true}));
  assert.ok(trustedUrl('https://login.microsoftonline.com/tenant/login','yquest',{login:true,microsoft:true}));
  for(const url of ['http://user.7speaking.com/login','https://user.7speaking.com.evil.test','https://user.7speaking.com@evil.test','https://evil.test/'])assert.equal(trustedUrl(url,'seven',{login:true}),false);
  assert.equal(trustedUrl('https://sub.projet-voltaire.fr/login','voltaire',{login:true}),false);
});
test('a connected session is reused without filling fields, navigating or submitting',async()=>{
  const diagnostic={};let actions=0;
  await ensureAuthenticated({url:()=> 'https://user.7speaking.com/home'},'seven',{credentials,diagnostics:diagnostic,read:async()=>({kind:'authenticated'}),fill:async()=>{actions++;},click:async()=>{actions++;}});
  assert.equal(diagnostic.status,'reused');assert.equal(actions,0);
});
test('login fills username and password in order and confirms authentication before returning',async()=>{
  let connected=false;const actions=[],diagnostics={};
  await ensureAuthenticated({url:()=> 'https://user.7speaking.com/login'},'seven',{credentials,diagnostics,wait:async()=>{},read:async()=>connected?{kind:'authenticated'}:form,
    fill:async(_,value)=>{actions.push(value);},click:async()=>{actions.push('submit');connected=true;}});
  assert.deepEqual(actions,[credentials.username,credentials.password,'submit']);assert.equal(diagnostics.status,'connected');
  assert.equal(diagnostics.submissions,1);assert.equal(JSON.stringify(diagnostics).includes(credentials.password),false);
});
test('a rejected password is submitted once and never retried automatically',async()=>{
  let submits=0;const diagnostics={};
  await assert.rejects(ensureAuthenticated({url:()=> 'https://user.7speaking.com/login'},'seven',{credentials,diagnostics,wait:async()=>{},read:async()=>({...form,error:submits>0}),fill:async()=>{},click:async()=>{submits++;}}),e=>e.code==='AUTH_REJECTED');
  assert.equal(submits,1);
});
test('CAPTCHA, OTP and external redirects stop before exposing either credential',async()=>{
  let writes=0;
  for(const [url,state,code] of [['https://user.7speaking.com/login',{kind:'challenge'},'AUTH_INTERACTION_REQUIRED'],['https://evil.test',form,'AUTH_UNTRUSTED_ORIGIN'],['https://user.7speaking.com/login',{...form,formAction:'https://evil.test'},'AUTH_UNTRUSTED_ORIGIN']]){
    await assert.rejects(ensureAuthenticated({url:()=>url},'seven',{credentials,read:async()=>state,fill:async()=>{writes++;},click:async()=>{writes++;}}),e=>e.code===code);
  }
  assert.equal(writes,0);
});
test('MFA required during Microsoft SSO stops after the username, without sending a password',async()=>{
  let phase=0;const written=[];
  await assert.rejects(ensureAuthenticated({url:()=> 'https://login.microsoftonline.com/tenant'},'yquest',{credentials,wait:async()=>{},read:async()=>phase?{kind:'challenge'}:{kind:'microsoft-user',user:{},submit:{},formAction:'https://login.microsoftonline.com/tenant/login'},
    fill:async(_,value)=>written.push(value),click:async()=>{phase++;}}),e=>e.code==='AUTH_INTERACTION_REQUIRED');
  assert.deepEqual(written,[credentials.username]);
});
test('unexpected browser errors are replaced with a generic message instead of leaking filled values',async()=>{
  await assert.rejects(ensureAuthenticated({url:()=> 'https://user.7speaking.com/login'},'seven',{credentials,wait:async()=>{},read:async()=>form,fill:async()=>{throw new Error('fill("'+credentials.password+'") failed');}}),e=>e.code==='AUTH_FAILED'&&!e.message.includes(credentials.password)&&!e.stack.includes(credentials.password));
});
test('cancellation prevents automatic login and disabled accounts do not even inspect the page',async()=>{
  const signal=AbortSignal.abort();let writes=0;
  await assert.rejects(ensureAuthenticated({url:()=> 'https://user.7speaking.com/login'},'seven',{credentials,signal,read:async()=>form,fill:async()=>{writes++;}}),e=>e.code==='USER_CANCELLED');
  const result=await ensureAuthenticated({},'seven',{credentials:{...credentials,enabled:false},read:async()=>{throw new Error('not inspected');}});
  assert.equal(result.status,'not-configured');assert.equal(writes,0);
});
test('rate limiting stops before another login and removes its response listener',async()=>{
  let response,removed=false,writes=0;
  const page={url:()=> 'https://user.7speaking.com/login',on:(_,f)=>{response=f;},off:(_,f)=>{removed=f===response;}};
  await assert.rejects(ensureAuthenticated(page,'seven',{credentials,read:async()=>{response({status:()=>429});return form;},fill:async()=>{writes++;}}),e=>e.code==='AUTH_RATE_LIMITED');
  assert.equal(writes,0);assert.equal(removed,true);
});
test('the original exercise is restored only after a confirmed login',async()=>{
  for (const route of ['/quiz/news/42', '/workshop/linguistic-content/grammar/sheet/13', '/professional-survival-kit/46/1/1']) {
    const original = 'https://user.7speaking.com' + route;
    let url = original, phase = 0;
    const visits = [];
    const page = { url: () => url, goto: async next => { visits.push(next); url = next; } };
    await ensureAuthenticated(page, 'seven', {
      credentials, wait: async () => {},
      read: async () => phase === 2 ? { kind: 'authenticated' } : url.endsWith('/login') ? form : { kind: 'waiting' },
      fill: async () => { phase = 1; },
      click: async () => { phase = 2; url = 'https://user.7speaking.com/home'; }
    });
    assert.equal(url, original);
    assert.deepEqual(visits, ['https://user.7speaking.com/login', original]);
  }
});
test('catalog read retries never replay an authentication rejected by HTTP 429',async()=>{
  const {withReadOnlyRetry}=require('../app/adapters/platform-network.cjs');let observer,reads=0,waits=0;
  const page={on:(_,f)=>{observer=f;},off:()=>{}};
  await assert.rejects(withReadOnlyRetry(page,async()=>{reads++;observer({status:()=>429,url:()=> 'https://vimtails.com/track-api/api/login',headers:()=>({'retry-after':'0'})});
    throw Object.assign(new Error('Login limited'),{code:'AUTH_RATE_LIMITED'});
  },{wait:async()=>{waits++;}}),e=>e.code==='AUTH_RATE_LIMITED');
  assert.equal(reads,1);assert.equal(waits,0);
});

test('7Speaking asks for manual SSO or the assigned Ynov identifier without submitting a password', async () => {
  let submissions = 0;
  let fills = 0;
  await assert.rejects(ensureAuthenticated({ url: () => 'https://user.7speaking.com/login' }, 'seven', {
    credentials,
    read: async () => ({ ...form, sso: { selector: 'a', index: 0 } }),
    fill: async () => { fills++; },
    click: async () => { submissions++; }
  }), error => error.code === 'AUTH_SEVEN_SSO_REQUIRED' && error.message.includes('ynov_XX1234'));
  assert.equal(submissions, 0);
  assert.equal(fills, 0);
});

test('7Speaking accepts the assigned Ynov identifier beside the optional SSO link', async () => {
  const values = [];
  let connected = false;
  await ensureAuthenticated({ url: () => 'https://user.7speaking.com/login' }, 'seven', {
    credentials: { ...credentials, username:'ynov_AB1234' },
    wait: async () => {},
    read: async () => connected ? {kind:'authenticated'} : {...form, sso:{selector:'a',index:0}},
    fill: async (_, value) => values.push(value),
    click: async target => { assert.equal(target.selector, 'button'); connected = true; }
  });
  assert.deepEqual(values, ['ynov_AB1234', credentials.password]);
});
