'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {credentialFile,getCredentials,credentialStatus,saveCredentials,deleteCredentials,redactSecrets}=require('../app/credentials.cjs');
function directory(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'comet-credentials-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('three accounts survive restart with exact special characters, without returning a password to the UI',t=>{
  const dir=directory(t),password=' spaces # = " \\ $() é 😀 ';
  for(const provider of ['yquest','seven','voltaire']){
    const status=saveCredentials(dir,{provider,username:provider+'@example.test',password,enabled:true});
    assert.equal(status.accounts[provider].hasPassword,true);assert.equal(JSON.stringify(status).includes(password),false);
    assert.equal(getCredentials(credentialFile(dir),provider).password,password);
  }
  assert.equal(Object.keys(credentialStatus(dir).accounts).length,3);
  assert.equal(fs.existsSync(path.join(dir,'settings.json')),false);
});
test('blank password preserves the same account, but never follows a changed username',t=>{
  const dir=directory(t);saveCredentials(dir,{provider:'seven',username:'first',password:'secret',enabled:true});
  saveCredentials(dir,{provider:'seven',username:'first',password:'',enabled:false});
  assert.equal(getCredentials(credentialFile(dir),'seven').enabled,false);
  assert.equal(getCredentials(credentialFile(dir),'seven').password,'secret');
  assert.throws(()=>saveCredentials(dir,{provider:'seven',username:'other',password:'',enabled:true}),/mot de passe/);
  assert.equal(getCredentials(credentialFile(dir),'seven').username,'first');
});
test('deleting one account leaves the others intact and no secret is written to public metadata',t=>{
  const dir=directory(t);
  for(const provider of ['yquest','voltaire'])saveCredentials(dir,{provider,username:provider,password:provider+'-secret',enabled:true});
  const status=deleteCredentials(dir,'yquest');
  assert.equal(status.accounts.yquest.hasPassword,false);assert.equal(getCredentials(credentialFile(dir),'yquest').enabled,false);
  assert.equal(getCredentials(credentialFile(dir),'voltaire').password,'voltaire-secret');
  assert.doesNotMatch(fs.readFileSync(credentialFile(dir),'utf8'),/yquest-secret/);
});
test('invalid inputs and malformed files cannot inject env keys or silently overwrite credentials',t=>{
  const dir=directory(t);
  for(const update of [{provider:'evil'},{username:'x\nYQUEST_PASSWORD=bad'},{password:'bad\nline'},{enabled:'yes'}])assert.throws(()=>saveCredentials(dir,{provider:'yquest',username:'a',password:'b',enabled:true,...update}));
  fs.writeFileSync(credentialFile(dir),'YQUEST_PASSWORD="one"\nYQUEST_PASSWORD="two"\n');
  assert.throws(()=>credentialStatus(dir),/Format/);
  assert.throws(()=>saveCredentials(dir,{provider:'seven',username:'a',password:'b',enabled:true}),/Format/);
  assert.match(fs.readFileSync(credentialFile(dir),'utf8'),/one/);
});
test('missing credentials do not enable automatic authentication or create a file',t=>{
  const dir=directory(t);assert.equal(getCredentials(credentialFile(dir),'seven').enabled,false);
  assert.equal(fs.existsSync(credentialFile(dir)),false);
});
test('report redaction removes nested and URL-encoded secrets while keeping protocol metadata stable',()=>{
  const password='a"#=éb';const value={type:'done',report:{status:'success',error:'Failure '+password,steps:[{details:encodeURIComponent(password)}]}};
  const clean=redactSecrets(value,[password]);
  assert.equal(clean.type,'done');assert.equal(clean.report.status,'success');assert.match(clean.report.error,/masqué/);
  assert.equal(clean.report.steps[0].details,'[masqué]');
  assert.equal(redactSecrets({status:'error',error:'error'},['error']).status,'error');
});
