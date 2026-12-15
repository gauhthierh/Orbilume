'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const PROVIDERS=Object.freeze({yquest:{name:'YQuest',prefix:'YQUEST'},seven:{name:'7Speaking',prefix:'SEVENSPEAKING'},voltaire:{name:'Projet Voltaire',prefix:'VOLTAIRE'}});
function credentialFile(directory){return path.join(directory,'.env');}
function validateProvider(provider){if(!Object.hasOwn(PROVIDERS,provider))throw new Error('Site de connexion invalide.');return PROVIDERS[provider];}
function readValues(filename){
  let text;
  try{
    const stat=fs.lstatSync(filename);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>131072)throw new Error();
    text=fs.readFileSync(filename,'utf8');
  }catch(error){if(error.code==='ENOENT')return {};throw new Error('Impossible de lire le fichier local des identifiants.');}
  const values={};
  for(const line of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
    if(!line.trim()||line.trim().startsWith('#'))continue;
    const match=line.match(/^([A-Z][A-Z0-9_]*)=(".*")\s*$/);
    if(!match||Object.hasOwn(values,match[1]))throw new Error('Format du fichier local des identifiants invalide.');
    let value;try{value=JSON.parse(match[2]);}catch{throw new Error('Format du fichier local des identifiants invalide.');}
    if(typeof value!=='string'||/[\0\r\n]/.test(value)||value.length>4096)throw new Error('Valeur invalide dans le fichier local des identifiants.');
    values[match[1]]=value;
  }
  return values;
}
function getCredentials(filename,provider){
  const {prefix}=validateProvider(provider),values=readValues(filename);
  const username=values[prefix+'_USERNAME']||'',password=values[prefix+'_PASSWORD']||'';
  return {username,password,enabled:values[prefix+'_AUTO_LOGIN']!=='false'&&!!username&&!!password};
}
function credentialStatus(directory){
  const values=readValues(credentialFile(directory));
  return {filePath:credentialFile(directory),accounts:Object.fromEntries(Object.entries(PROVIDERS).map(([id,{name,prefix}])=>[id,{
    name,username:values[prefix+'_USERNAME']||'',hasPassword:!!values[prefix+'_PASSWORD'],enabled:values[prefix+'_AUTO_LOGIN']!=='false'
  }]))};
}
function writeValues(directory,values){
  fs.mkdirSync(directory,{recursive:true});
  const filename=credentialFile(directory),temp=filename+'.'+randomUUID()+'.tmp';
  // Read first: a symlink, corrupt file or denied access is never overwritten.
  readValues(filename);
  const lines=['# Comet Studio — identifiants locaux. Ne pas partager ce fichier.'];
  for(const {prefix} of Object.values(PROVIDERS))for(const suffix of ['USERNAME','PASSWORD','AUTO_LOGIN']){
    const key=prefix+'_'+suffix;if(Object.hasOwn(values,key))lines.push(key+'='+JSON.stringify(values[key]));
  }
  try{
    fs.writeFileSync(temp,lines.join('\n')+'\n',{mode:0o600,flag:'wx'});
    fs.chmodSync(temp,0o600);fs.renameSync(temp,filename);
  }catch{try{fs.unlinkSync(temp);}catch{}throw new Error('Impossible d’enregistrer les identifiants locaux.');}
}
function saveCredentials(directory,input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Compte invalide.');
  const {prefix}=validateProvider(input.provider);
  if(typeof input.username!=='string'||!input.username.trim()||input.username.length>512||/[\0\r\n]/.test(input.username))throw new Error('Identifiant invalide.');
  if(typeof input.password!=='string'||input.password.length>4096||/[\0\r\n]/.test(input.password))throw new Error('Mot de passe invalide.');
  if(typeof input.enabled!=='boolean')throw new Error('Option de connexion invalide.');
  const values=readValues(credentialFile(directory)),username=input.username.trim();
  const oldUsername=values[prefix+'_USERNAME'];
  if(!input.password&&(!values[prefix+'_PASSWORD']||oldUsername!==username))throw new Error('Renseignez le mot de passe pour ce compte.');
  values[prefix+'_USERNAME']=username;
  if(input.password)values[prefix+'_PASSWORD']=input.password;
  values[prefix+'_AUTO_LOGIN']=String(input.enabled);
  writeValues(directory,values);return credentialStatus(directory);
}
function deleteCredentials(directory,provider){
  const {prefix}=validateProvider(provider),values=readValues(credentialFile(directory));
  for(const suffix of ['USERNAME','PASSWORD','AUTO_LOGIN'])delete values[prefix+'_'+suffix];
  writeValues(directory,values);return credentialStatus(directory);
}
function redactSecrets(value,secrets){
  const variants=[...new Set(secrets.filter(Boolean).flatMap(s=>{let encoded=s;try{encoded=encodeURIComponent(s);}catch{}return [s,encoded,JSON.stringify(s).slice(1,-1)];}))].sort((a,b)=>b.length-a.length);
  const clean=text=>variants.reduce((t,s)=>t.split(s).join('[masqué]'),text);
  const metadata=new Set(['status','type','phase','id','provider','test']);
  const visit=(x,key)=>typeof x==='string'?(metadata.has(key)?x:clean(x)):Array.isArray(x)?x.map(v=>visit(v)):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).map(([k,v])=>[k,visit(v,k)])):x;
  return visit(value);
}
module.exports={PROVIDERS,credentialFile,getCredentials,credentialStatus,saveCredentials,deleteCredentials,redactSecrets};
