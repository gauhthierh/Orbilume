'use strict';

// Les lectures froides restent dans le navigateur (et son VPN éventuel).
// Seules les réponses GET déjà reçues dans cet onglet sont réutilisées.
function createReadCache({ onLimit = () => {}, onError = () => {}, spacingMs = 150, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const cache = new Map(), pending = new Map(), receivers = new Map();
  const stats = { requests: 0, hits: 0, invalidations: 0 };
  let queue = Promise.resolve(), limited = false, stopped = false;
  const eligible = request => request.method() === 'GET' && /^https:\/\/vimtails\.com\/track-api\/api\/(?:events|modules|exercises|quizzes|courses|projects|onboardings)(?:\/|\?|$)/.test(request.url());
  async function observe(response) {
    if (!eligible(response.request())) return;
    const key = response.url(), receiver = receivers.get(key);
    if (!receiver) return;
    try {
      if (response.status() === 429) {
        limited = true;
        onLimit({ url: key, headers: response.headers() });
        throw new Error('Audit suspendu après HTTP 429.');
      }
      const headers = { ...response.headers() };
      for (const name of ['content-encoding','content-length','transfer-encoding','set-cookie']) delete headers[name];
      const item = { status: response.status(), headers, body: await response.body() };
      if (item.status === 200) cache.set(key, item);
      receiver.resolve(item);
    } catch (error) { receiver.reject(error); }
  }
  async function handle(route) {
    const request = route.request();
    if (limited || stopped) return route.abort().catch(() => {});
    if (!eligible(request)) return route.continue().catch(error => { if (!/closed|disposed|cancel/i.test(error.message)) onError(error); });
    const key = request.url();
    let continued = false;
    try {
      if (cache.has(key)) { stats.hits++; return await route.fulfill(cache.get(key)); }
      if (pending.has(key)) {
        stats.hits++;
        const response = await pending.get(key);
        if (limited) return route.abort().catch(() => {});
        return await route.fulfill(response);
      }
      // Ne pas mettre les requêtes Angular en attente les unes derrière les
      // autres : leurs délais démarrent avant l'interception. L'ordre des
      // visites reste séquentiel ; le navigateur gère son réseau habituel.
      const read = Promise.resolve().then(async () => {
        if(stopped)throw new Error('Audit closed.');
        await wait(spacingMs);
        if (limited || stopped) throw new Error('Audit suspendu ou closed.');
        const failure=request.failure?.();
        if(failure)throw new Error((/ERR_ABORTED/i.test(failure.errorText)?'Lecture cancelled : ':'Lecture impossible : ')+failure.errorText);
        stats.requests++;
        let timer;
        const received = new Promise((resolve,reject) => {
          receivers.set(key,{resolve,reject});
          timer=setTimeout(()=>reject(new Error('Réponse de lecture absente : ' + new URL(key).pathname)),20000);
        });
        received.catch(()=>{});
        try { continued=true; await route.continue(); return await received; }
        finally { clearTimeout(timer);receivers.delete(key); }
      });
      queue=Promise.allSettled([...pending.values(),read]);pending.set(key,read);
      try { await read; } finally { pending.delete(key); }
    } catch (error) {
      if (!continued) await route.abort().catch(()=>{});
      if (!limited && !/closed|disposed|cancel/i.test(error.message)) { stop();onError(error); }
    }
  }
  function invalidateProgress(exerciseId=null) {
    for (const key of cache.keys()) if (/\/progress(?:\?|$)/.test(key) &&
      (exerciseId===null || new URL(key).pathname.endsWith('/exercises/'+exerciseId+'/progress'))) { cache.delete(key);stats.invalidations++; }
  }
  async function idle() {
    for (;;) {
      const current=queue;await current;await wait(500);
      if(current===queue && pending.size===0)return;
    }
  }
  function stop(){stopped=true;for(const receiver of receivers.values())receiver.reject(new Error('Audit closed.'));}
  function failed(request){
    const receiver=receivers.get(request.url());
    if(receiver){const error=request.failure()?.errorText||'Network error';receiver.reject(new Error((/ERR_ABORTED/i.test(error)?'Lecture cancelled : ':'Lecture impossible : ')+error));}
  }
  return {handle,observe,failed,stats,invalidateProgress,idle,stop};
}
module.exports={createReadCache};
