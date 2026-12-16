'use strict';
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {getCredentials}=require('./credentials.cjs');
const AUTH_SITES=Object.freeze({
  yquest:{name:'YQuest',home:'https://ynov.vimtails.fr/home/dashboard',login:'https://ynov.vimtails.fr/auth/login',loginHosts:['ynov.vimtails.fr'],appHosts:['ynov.vimtails.fr']},
  seven:{name:'7Speaking',home:'https://user.7speaking.com/home',login:'https://user.7speaking.com/login',loginHosts:['user.7speaking.com'],appHosts:['user.7speaking.com']},
  voltaire:{name:'Projet Voltaire',home:'https://compte.groupe-voltaire.fr/',login:'https://compte.groupe-voltaire.fr/login',loginHosts:['compte.groupe-voltaire.fr','www.projet-voltaire.fr','projet-voltaire.fr'],appHosts:['compte.groupe-voltaire.fr','projet-voltaire.fr','*.projet-voltaire.fr']}
});
function trustedUrl(value,provider,{login=false,microsoft=false}={}){
  let u;try{u=new URL(value);}catch{return false;}
  if(u.protocol!=='https:'||u.username||u.password||!AUTH_SITES[provider])return false;
  if(microsoft&&u.hostname==='login.microsoftonline.com')return true;
  return (login?AUTH_SITES[provider].loginHosts:AUTH_SITES[provider].appHosts).some(host=>host.startsWith('*.')?u.hostname.endsWith(host.slice(1)):u.hostname===host);
}
function readAuthState(provider){
  const visible=el=>!!el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  const all=selector=>[...document.querySelectorAll(selector)].map((el,index)=>({el,index})).filter(x=>visible(x.el));
  const describe=(selector,item)=>({selector,index:item.index});
  const buttons='button,input[type="submit"],a[href]';
  const text=el=>(el.innerText||el.value||el.textContent||'').trim();
  const button=pattern=>all(buttons).filter(x=>pattern.test(text(x.el))&&!x.el.matches(':disabled,[aria-disabled="true"]'));
  const body=document.body?.innerText||'';
  const challenge=all('input[autocomplete="one-time-code"],input[name="otc"],#idDiv_SAOTCS_Proofs,#idRichContext_DisplaySign,iframe[src*="recaptcha"][title*="challenge"],iframe[src*="hcaptcha"][title*="challenge"]');
  if(challenge.length||/vérifiez que vous êtes humain|verify you are human|approve sign.in request|approuvez la demande de connexion|authentification multifacteur/i.test(body))return {kind:'challenge'};
  if(location.hostname==='login.microsoftonline.com'){
    if(all('#usernameError,#passwordError,#errorText').some(x=>text(x.el)))return {kind:'rejected'};
    const submit=all('input#idSIButton9,button#idSIButton9')[0];
    const user=all('input#i0116')[0],password=all('input#i0118')[0];
    if(user&&submit)return {kind:'microsoft-user',user:describe('input#i0116',user),submit:describe('input#idSIButton9,button#idSIButton9',submit),formAction:user.el.form?.action||location.href};
    if(password&&submit)return {kind:'microsoft-password',password:describe('input#i0118',password),submit:describe('input#idSIButton9,button#idSIButton9',submit),formAction:password.el.form?.action||location.href};
    if(submit&&/stay signed in|rester connecté/i.test(body))return {kind:'stay-signed-in',submit:describe('input#idSIButton9,button#idSIButton9',submit)};
    return {kind:'waiting'};
  }
  const passwords=all('input[type="password"],input[autocomplete="current-password"]');
  const password=passwords.length===1?passwords[0]:null;
  if(password){
    const form=password.el.form||password.el.closest('form');
    if(!form)return {kind:'unsupported'};
    const users=all('input').filter(x=>form.contains(x.el)&&x.el!==password.el&&!x.el.matches('[type="hidden"],[type="checkbox"],[type="submit"],[type="button"],[type="password"]')&&
      /^(?:username|email|login|identifiant|identifier)$/i.test(x.el.name||x.el.id||''));
    // Keep the form restriction even for an unusual field name.
    const fallback=all('input').filter(x=>form.contains(x.el)&&['text','email'].includes(x.el.type)&&!x.el.readOnly);
    const user=users.length===1?users[0]:fallback.length===1?fallback[0]:null;
    const submits=all(buttons).filter(x=>form.contains(x.el)&&(x.el.type==='submit'||/^(?:se connecter|je me connecte|connexion|log in|login|sign in|connect)$/i.test(text(x.el))));
    if(!user||submits.length!==1)return {kind:'unsupported'};
    const errors=all('[role="alert"],.login__error,.af-alert.is-error').some(x=>/incorrect|invalide|refus|failed|wrong|invalid|réessay/i.test(text(x.el)));
    const sso=provider==='seven'?all('a.login__sso__button__visible').filter(x=>x.el.getAttribute('href')&&x.el.getAttribute('href')!=='#'):[];
    return {kind:'password',user:describe('input',user),password:describe('input[type="password"],input[autocomplete="current-password"]',password),submit:describe(buttons,submits[0]),formAction:form.action||location.href,error:errors,
      discovering:provider==='yquest'&&all('app-login .af-hint').some(x=>/recherche de la connexion/i.test(text(x.el))),sso:sso.length===1?describe('a.login__sso__button__visible',sso[0]):null};
  }
  const sso=provider==='seven'?all('a.login__sso__button__visible').filter(x=>x.el.getAttribute('href')&&x.el.getAttribute('href')!=='#'):
    all('app-login button').filter(x=>/^continuer avec /i.test(text(x.el)));
  if(sso.length===1)return {kind:'sso',submit:describe(provider==='seven'?'a.login__sso__button__visible':'app-login button',sso[0])};
  const username=provider==='yquest'?all('app-login input#email'):[];
  if(username.length===1)return {kind:'username-only',user:describe('app-login input#email',username[0])};
  const passwordMode=button(/^connexion par mot de passe$/i);
  if(provider==='voltaire'&&location.hostname==='compte.groupe-voltaire.fr'&&passwordMode.length===1)return {kind:'password-mode',submit:describe(buttons,passwordMode[0])};
  const loginRoute=/\/(?:auth\/)?(?:login|connexion|sign-in)(?:\/|$)/i.test(location.pathname);
  if(!loginRoute){
    const logout=button(/^(déconnexion|se déconnecter|log out|logout|sign out)$/i).length||all('a[href*="logout"]').length;
    if(provider==='yquest'&&(logout||all('a[href="/home/events"],app-event-detail,app-exercise-detail,app-home').length))return {kind:'authenticated'};
    if(provider==='seven'&&localStorage.getItem('sessionId')&&all('#root').length)return {kind:'authenticated'};
    if(provider==='voltaire'&&location.hostname.endsWith('.projet-voltaire.fr')&&(logout||all('div[tabindex="0"],[data-testid="button"]').length||
      location.pathname==='/selection-module'&&all('button,[role="button"]').some(x=>/^(commencer|reprendre|continuer)$/i.test(text(x.el)))))return {kind:'authenticated'};
    if(provider==='voltaire'&&location.hostname==='compte.groupe-voltaire.fr'){
      const links=all('a[href]').filter(x=>{try{const u=new URL(x.el.href);return u.protocol==='https:'&&u.hostname==='compte.groupe-voltaire.fr'&&/\/tool\/pv\//.test(u.pathname)&&/^entra[îi]nement$/i.test(text(x.el));}catch{return false;}});
      // Product selection is navigation, not another login submission.
      if(links.length===1)return {kind:'authenticated'};
    }
  }
  const entry=button(/^(?:connexion|se connecter|je me connecte|accéder à mon espace)$/i);
  if(entry.length===1)return {kind:'entry',submit:describe(buttons,entry[0])};
  return {kind:'waiting',loginRoute};
}
function authError(code,message){return Object.assign(new Error(message),{code});}
async function ensureAuthenticated(page,provider,{credentials,diagnostics={},checkpoint=async()=>{},signal,timeoutMs=30000,wait,read,fill,click}={}){
  const site=AUTH_SITES[provider];if(!site)throw new Error('Site de connexion invalide.');
  const account=credentials??getCredentials(process.env.COMET_CREDENTIALS_FILE||path.resolve(__dirname,'../.env'),provider);
  if(!account.enabled||!account.username||!account.password){diagnostics.status='not-configured';return diagnostics;}
  diagnostics.status='checking';diagnostics.submissions=0;
  const pause=wait||((ms)=>delay(ms,undefined,{signal}));
  const navigationError=error=>/Execution context was destroyed|Cannot find context with specified id|because of a navigation/i.test(error.message||'');
  const inspect=read||(async()=>{try{return await page.evaluate(readAuthState,provider);}catch(error){if(navigationError(error))return {kind:'waiting',navigating:true};throw error;}});
  const checked=async()=>{await checkpoint();signal?.throwIfAborted();if(!trustedUrl(page.url(),provider,{login:true,microsoft:true})&&!trustedUrl(page.url(),provider))throw authError('AUTH_UNTRUSTED_ORIGIN','La connexion a été redirigée vers un domaine non pris en charge. Aucun identifiant n’y est saisi.');};
  const type=fill|| (async(target,value)=>{
    await checked();
    await page.locator(target.selector).nth(target.index).evaluate((el,text)=>{
      if(!el.isConnected||!el.getClientRects().length||el.disabled||el.readOnly)throw new Error('Champ inaccessible');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,text);
      el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));el.dispatchEvent(new Event('blur',{bubbles:true}));
    },value,{timeout:5000});
  });
  const press=click|| (async target=>{
    await checked();const locator=page.locator(target.selector).nth(target.index);
    const readyDeadline=Date.now()+5000;
    while(!await locator.isEnabled()){
      await checked();if(Date.now()>=readyDeadline)throw authError('AUTH_FORM_UNSUPPORTED','Le bouton de connexion reste désactivé. Vérifiez le compte ou la vérification de sécurité.');
      await pause(100);
    }
    const href=await locator.evaluate(el=>el.tagName==='A'?el.href:null);
    if(href){
      if(!trustedUrl(href,provider,{login:true,microsoft:true})&&!trustedUrl(href,provider))throw authError('AUTH_UNTRUSTED_ORIGIN','Lien de connexion dirigé vers un domaine non pris en charge.');
      await page.goto(href,{waitUntil:'domcontentloaded',timeout:15000});return;
    }
    try{await locator.evaluate(el=>{
      if(!el.isConnected||!el.getClientRects().length||el.matches(':disabled,[aria-disabled="true"]'))throw new Error('Bouton indisponible');el.click();
    },undefined,{timeout:5000});}catch(error){if(!navigationError(error))throw error;}
  });
  const attempted=new Set();let userFilled=false,navigated=false,limited=false;
  const sevenLocalAccount = provider === 'seven' && /^ynov_[a-z0-9]+$/i.test(account.username.trim());
  const onResponse=response=>{if(response.status()===429)limited=true;};
  page.on?.('response',onResponse);
  const original=page.url();let restored=false;
  const resume=trustedUrl(original,provider)&&/\/(?:events|document|quiz|workshop|professional-survival-kit|exercice|entrainement)\//.test(new URL(original).pathname);
  const deadline=Date.now()+timeoutMs;
  try{
    do{
      await checked();let state=await inspect();
      if(limited)throw authError('AUTH_RATE_LIMITED','Le site limite les connexions (HTTP 429). Aucune nouvelle tentative automatique.');
      if(state.kind==='authenticated'){
        if(diagnostics.submissions&&resume&&!restored&&page.url()!==original){restored=true;await checked();await page.goto(original,{waitUntil:'domcontentloaded',timeout:15000});continue;}
        diagnostics.status=diagnostics.submissions?'connected':'reused';return diagnostics;
      }
      if (provider === 'seven' && (state.kind === 'sso' || state.sso && !sevenLocalAccount)) {
        throw authError('AUTH_SEVEN_SSO_REQUIRED', '7Speaking demande la connexion Ynov. Terminez le SSO dans Comet, ou utilisez votre identifiant 7Speaking de type ynov_XX1234 dans Comptes enregistrés.');
      }
      if(state.kind==='challenge')throw authError('AUTH_INTERACTION_REQUIRED','Une vérification de sécurité ou une double authentification est demandée. Terminez-la dans Comet, puis relancez la session.');
      if(state.kind==='rejected'||state.error&&diagnostics.submissions)throw authError('AUTH_REJECTED','Connexion refusée. Vérifiez le compte enregistré dans Studio. Aucune nouvelle tentative automatique.');
      if(state.kind==='unsupported')throw authError('AUTH_FORM_UNSUPPORTED','Le formulaire de connexion n’est pas reconnu sans ambiguïté. Aucun identifiant envoyé.');
      if(['password','username-only'].includes(state.kind)&&!userFilled){
        if(!trustedUrl(page.url(),provider,{login:true})||state.formAction&&!trustedUrl(state.formAction,provider,{login:true}))throw authError('AUTH_UNTRUSTED_ORIGIN','Formulaire de connexion dirigé vers un domaine non autorisé.');
        await type(state.user,account.username);userFilled=true;
        // YQuest discovers enforced school SSO after the email debounce.
        await pause(1000);continue;
      }
      const stage=state.kind+'@'+new URL(page.url()).origin;
      if(state.discovering){await pause(250);continue;}
      if(state.kind==='password'&&state.sso&&!sevenLocalAccount&&!attempted.has('sso@'+new URL(page.url()).origin)){
        attempted.add('sso@'+new URL(page.url()).origin);await press(state.sso);await pause(300);continue;
      }
      if(['entry','portal','password-mode','sso','stay-signed-in'].includes(state.kind)&&!attempted.has(stage)){
        attempted.add(stage);await press(state.submit);await pause(300);continue;
      }
      if(state.kind==='password'&&!attempted.has(stage)){
        if(!trustedUrl(page.url(),provider,{login:true})||!trustedUrl(state.formAction,provider,{login:true}))throw authError('AUTH_UNTRUSTED_ORIGIN','Formulaire de connexion dirigé vers un domaine non autorisé.');
        await type(state.password,account.password);await pause(150);
        const fresh=await inspect();
        if(fresh.kind!=='password')continue;
        if(!trustedUrl(fresh.formAction,provider,{login:true}))throw authError('AUTH_UNTRUSTED_ORIGIN','La destination du formulaire de connexion a changé.');
        attempted.add(stage);diagnostics.submissions++;await press(fresh.submit);await pause(300);continue;
      }
      if(['microsoft-user','microsoft-password'].includes(state.kind)&&!attempted.has(stage)){
        if(!trustedUrl(state.formAction,provider,{microsoft:true,login:true}))throw authError('AUTH_UNTRUSTED_ORIGIN','Destination de connexion Microsoft non prise en charge.');
        attempted.add(stage);await type(state.user||state.password,state.kind==='microsoft-user'?account.username:account.password);
        await pause(150);diagnostics.submissions++;await press(state.submit);await pause(300);continue;
      }
      if(state.kind==='waiting'&&!state.loginRoute&&!state.navigating&&!navigated&&!diagnostics.submissions&&!userFilled&&new URL(page.url()).hostname!=='login.microsoftonline.com'){
        // Give an application restoring its session a chance before navigating.
        await pause(500);state=await inspect();
        if(state.kind==='authenticated')continue;
        if(state.kind!=='waiting')continue;
        navigated=true;await checked();await page.goto(site.login,{waitUntil:'domcontentloaded',timeout:15000});continue;
      }
      await pause(250);
    }while(Date.now()<deadline);
    throw authError('AUTH_UNCONFIRMED','Connexion non confirmée. Vérifiez les identifiants ou terminez la vérification dans Comet. La connexion n’est pas renvoyée.');
  }catch(error){
    diagnostics.status=signal?.aborted?'cancelled':'error';
    const known=typeof error.code==='string'&&error.code.startsWith('AUTH_');
    diagnostics.code=known?error.code:'AUTH_FAILED';
    if(signal?.aborted)throw authError('USER_CANCELLED','Connexion annulée.');
    if(known)throw error;
    // Playwright errors may contain filled values or form contents.
    throw authError('AUTH_FAILED','La connexion automatique n’a pas abouti. Aucun détail sensible n’est conservé.');
  }finally{page.off?.('response',onResponse);}
}
module.exports={AUTH_SITES,trustedUrl,readAuthState,ensureAuthenticated};
