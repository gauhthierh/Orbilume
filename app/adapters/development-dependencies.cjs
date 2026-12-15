'use strict';

async function ensureDevelopmentDependencies(page, diagnostics, {checkpoint=async()=>{},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),timeoutMs=60000,progress=()=>{}}={}) {
  const scope=page.locator('vt-dev-session-container');
  if(!await scope.count())return;
  const missing=(await scope.locator('.student-error:visible').allTextContents()).join('\n').match(/No module named ['"]([^'"]+)['"]/);
  if(!missing)return;
  const name=missing[1].split('.')[0].toLowerCase();
  const attempts=diagnostics.dependencies ||= [];
  const failure=message=>Object.assign(new Error(message),{code:'YQUEST_DEPENDENCY_REQUIRED'});
  if(!/^[a-z][a-z0-9_-]{0,63}$/.test(name)||attempts.some(a=>a.name===name)||attempts.length>=3) {
    throw failure('Dépendance Python indisponible : '+name+'. Consultez le terminal de cet atelier.');
  }
  const entry={name,command:'pip install '+name,success:false};attempts.push(entry);
  progress(name);
  await checkpoint();
  await scope.getByRole('button',{name:/^SANDBOX(?:\s+\d+)?$/i}).click({timeout:15000});
  await scope.getByRole('button',{name:/^TERMINAL$/i}).filter({visible:true}).click({timeout:15000});
  const terminal=scope.locator('vt-dev-session-terminal');
  const input=terminal.locator('input.term-input:visible');
  await input.waitFor({state:'visible',timeout:15000});
  const before=await terminal.innerText();
  await checkpoint();
  // Uniquement le terminal Python virtuel de YQuest. Aucun shell système,
  // aucune commande produite par l'Assistant ni argument supplémentaire.
  await input.fill(entry.command);await input.press('Enter');
  const deadline=Date.now()+timeoutMs;
  const installed=new RegExp('Successfully installed\\s+'+name+'(?:\\b|[-_])|Requirement already satisfied:\\s*'+name+'\\b','i');
  do {
    await checkpoint();
    const text=await terminal.innerText();
    const recent=text.startsWith(before)?text.slice(before.length):text;
    const error=(await scope.locator('.student-error:visible').allTextContents()).join('\n');
    if(installed.test(recent)&&!error.includes("No module named '"+name+"'")&&!error.includes('No module named "'+name+'"')) {
      entry.success=true;break;
    }
    if(/ERROR:|not allowed|installation.*(?:échoué|refusée)/i.test(recent)) {
      entry.error=recent.slice(-2000);throw failure('Installation refusée par le terminal YQuest : '+entry.error);
    }
    await wait(250);
  }while(Date.now()<deadline);
  if(!entry.success)throw failure('Installation de '+name+' non confirmée. La commande n’est pas rejouée.');
  await scope.getByRole('button',{name:/^ÉDITEUR$/i}).click({timeout:15000});
}
module.exports={ensureDevelopmentDependencies};
