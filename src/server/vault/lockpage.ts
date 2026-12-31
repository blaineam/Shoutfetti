// The page shown while Shoutfetti is locked, being set up, or being protected. Plain HTML and a small script, with no dependence on the
// web app (which is only served once there is data to open), written in the visitor's language.
import { msg, type Language } from '../../shared/i18n/core.ts';
import { trUi } from '../i18n.ts';
import { page } from '../managed/chrome.ts';
import type { State, VaultStatus } from '../runtime.ts';

/** Every phrase the page and its script use, so the translation files and the script see the same list. */
function words(language: Language): Record<string, string> {
  const say = (key: string) => trUi(language, key);
  return {
    unlock: say(msg('Unlock')),
    passphrase: say(msg('Passphrase')),
    recoveryKey: say(msg('Use the recovery key instead')),
    recoveryLabel: say(msg('Recovery key')),
    usePassphrase: say(msg('Use the passphrase instead')),
    keyFile: say(msg('Use a key file')),
    working: say(msg('Working…')),
    saved: say(msg('I have stored the recovery key somewhere safe, away from this computer')),
    recoveryTitle: say(msg('Your recovery key')),
    recoveryHelp: say(msg('This is the only other way to open your data. Shoutfetti cannot show it again. Print it or write it down and keep it somewhere safe that is not this computer. If you lose both the passphrase and this key, your data is gone for good and nobody can get it back.')),
    print: say(msg('Print')),
    done: say(msg('Continue')),
    again: say(msg('Type the passphrase again')),
    mismatch: say(msg('The two do not match.')),
    code: say(msg('Setup code')),
    setCreate: say(msg('Protect my data')),
    skip: say(msg('Continue without encryption')),
    skipWarning: say(msg('Without encryption, anyone who copies this computer’s disk can read your contacts, messages and files. Continue anyway?')),
    resume: say(msg('Finish protecting')),
    failed: say(msg('That did not work.')),
    startBlank: say(msg('Start with a blank workspace')),
    restore: say(msg('Restore from a move file')),
    restoreHelp: say(msg('Already use Shoutfetti on another computer? Bring everything across with a move file. You can also do this later in Settings.')),
    passkeyUnsupported: say(msg('This browser or passkey cannot unlock your data. Use your passphrase instead.')),
  };
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function lockPage({ state, language, status, managed = false }: { state: State; language: Language; status: VaultStatus; managed?: boolean }): string {
  const say = (key: string) => escape(trUi(language, key));
  const w = words(language);
  const titles: Record<string, [string, string]> = {
    locked: [msg('Shoutfetti is locked'), status.passkeys.length ? msg('Your data is encrypted. Tap your passkey to open it. Scheduled posts and messages wait until you do.') : msg('Your data is encrypted. Enter your passphrase to open it. Scheduled posts and messages wait until you do.')],
    working: [msg('Shoutfetti is locked'), msg('Your posts and sends go on without you. Enter your passphrase to see or change anything.')],
    fresh: [msg('Protect your data'), msg('Choose a passphrase. Everything Shoutfetti stores is encrypted with a key that only this passphrase (or your recovery key) can open. It is never kept on this computer.')],
    interrupted: [msg('Protecting your data was interrupted'), msg('Enter your passphrase to finish. Nothing was lost.')],
    migrating: [msg('Protecting your data'), msg('Shoutfetti is encrypting everything it stores and checking each piece. This can take a few minutes. Leave this page open.')],
  };
  if (managed) titles.fresh = [msg('Choose a passphrase for your workspace'), msg('Pick a few ordinary words you will remember. Nobody, including the people who run this service, can reset it for you. You will also get a recovery key: keep both somewhere safe.')];
  const [title, lead] = titles[status.keepsOpen && state === 'locked' ? 'working' : state] ?? titles.locked!;
  const names = [msg('Your email'), msg('Open the link'), msg('Choose a passphrase'), msg('Bring your data')];
  const steps = managed && state === 'fresh' ? `<ol class="steps" id="steps" aria-label="${say(msg('Getting started'))}">${names.map((n, i) => `<li class="${i < 2 ? 'done' : i === 2 ? 'now' : ''}">${say(n)}</li>`).join('')}</ol>` : '';
  const overdue = !status.keepsOpen && status.nextDue !== null && status.nextDue <= Date.now();
  const form = state === 'locked' ? `
    ${status.passkeys.length ? `<button type="button" id="passkey">${say(msg('Unlock with passkey'))}</button>` : ''}
    <form id="unlock" autocomplete="off">
      <label id="l-pass">${say(msg('Passphrase'))}<input type="password" id="pass" autocomplete="current-password" autofocus></label>
      <label id="l-rec" hidden>${say(msg('Recovery key'))}<input type="text" id="rec" autocomplete="off" spellcheck="false"></label>
      <button type="submit" id="go">${say(msg('Unlock'))}</button>
      <p class="links"><a href="#" id="toggle">${say(msg('Use the recovery key instead'))}</a> · <a href="#" id="file">${say(msg('Use a key file'))}</a><input type="file" id="keyfile" hidden></p>
    </form>` : state === 'fresh' ? `
    <form id="setup" autocomplete="off">
      ${managed ? '' : `<label>${say(msg('Setup code'))}<input type="text" id="code" autocomplete="off" inputmode="numeric"></label>`}
      <label>${say(msg('Passphrase'))}<input type="password" id="pass" autocomplete="new-password" ${managed ? 'autofocus minlength="12"' : ''}></label>
      ${managed ? `<p class="hint">${say(msg('At least 12 characters. A few ordinary words in a row is a good passphrase.'))}</p>` : ''}
      <label>${say(msg('Type the passphrase again'))}<input type="password" id="pass2" autocomplete="new-password"></label>
      <button type="submit" id="go">${say(msg('Protect my data'))}</button>
      ${managed ? '' : `<p class="links"><a href="#" id="skip">${say(msg('Continue without encryption'))}</a></p>`}
    </form>` : state === 'interrupted' ? `
    <form id="resume" autocomplete="off">
      <label>${say(msg('Passphrase'))}<input type="password" id="pass" autocomplete="current-password" autofocus></label>
      <button type="submit" id="go">${say(msg('Finish protecting'))}</button>
    </form>` : '<div id="progress" class="bar"><div></div></div>';
  const notice = state === 'locked' && overdue
    ? `<p class="warn">${say(msg('Something was due while Shoutfetti was locked. It will be handled as soon as you unlock.'))}</p>` : '';
  const error = state === 'interrupted' && status.error ? `<p class="warn">${escape(status.error)}</p>` : '';
  const stateError = `<p class="err" id="err" role="alert"></p><p class="err" id="nojs">${say(msg('This page could not finish loading. Reload it. If it happens again, turn off content blockers for this site and contact the operator.'))}</p><div id="after"></div>`;
  // On the hosted service the page wears the same header, type and footer as the rest of the service (and its marketing site).
  if (managed) {
    return page({
      language, title, lead, bodyAttrs: `data-state="${state}" data-managed="1"`, scripts: '<script src="/api/vault/lock.js"></script>',
      body: `${steps}${notice}${error}${form}${stateError}<script type="application/json" id="words">${JSON.stringify(w).replace(/</g, '\\u003c')}</script>`,
    });
  }
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(trUi(language, title))}</title>
<style>
:root{color-scheme:light dark;font-family:system-ui,-apple-system,Segoe UI,sans-serif;--bg:#f4f1fa;--card:#fff;--ink:#1d1830;--mute:#5d5675;--line:#d9d3ea;--accent:#6a3df0;--soft:#ece6ff;--bad:#b3210a}
@media(prefers-color-scheme:dark){:root{--bg:#17142a;--card:#221e3b;--ink:#eeeaf8;--mute:#b6afd2;--line:#443f68;--soft:#2e2850;--bad:#ff9d85}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(60rem 30rem at 50% -8rem,var(--soft),var(--bg));color:var(--ink);line-height:1.5}
main{width:min(30rem,94vw);margin:1.5rem 0;padding:clamp(1.3rem,4vw,2rem);border-radius:1.1rem;border:1px solid var(--line);box-shadow:0 10px 40px #1d18301a;background:var(--card)}
h1{font-size:1.45rem;line-height:1.25;margin:.2rem 0 .6rem}p{margin:.6rem 0}label{display:block;margin:.9rem 0 .3rem;font-size:.95rem;font-weight:600}
input[type=password],input[type=text]{display:block;width:100%;margin-top:.3rem;padding:.75rem .85rem;font:inherit;border:1px solid var(--line);border-radius:.7rem;background:var(--card);color:var(--ink)}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
button{width:100%;min-height:3rem;padding:.7rem;font:inherit;font-weight:650;border:0;border-radius:.75rem;background:var(--accent);color:#fff;cursor:pointer;margin-top:.7rem}
button.plain{background:transparent;color:var(--accent);border:1px solid var(--accent)}
button:disabled{opacity:.55;cursor:default}.links{font-size:.88rem;text-align:center}a{color:var(--accent)}.hint{margin:.3rem 0 0;font-size:.85rem;color:var(--mute)}
.warn{background:#ffe6e0;color:#7a1a05;padding:.7rem .9rem;border-radius:.7rem;font-size:.92rem}
.err{color:var(--bad);min-height:1.3em;font-size:.92rem;font-weight:600}.bar{height:.6rem;background:var(--line);border-radius:1rem;overflow:hidden}.bar div{height:100%;width:0;background:var(--accent);transition:width .4s}
.steps{display:flex;gap:.4rem;list-style:none;padding:0;margin:0 0 1.2rem;font-size:.78rem;color:var(--mute)}.steps li{flex:1;border-top:4px solid var(--line);padding-top:.35rem}.steps li.done{border-color:var(--accent);color:var(--ink)}.steps li.now{border-color:var(--accent);color:var(--ink);font-weight:700}
#nojs{visibility:hidden;margin:0;height:0;overflow:hidden}body:not([data-ready]) #nojs{animation:nojs 0s 4s forwards}@keyframes nojs{to{visibility:visible;height:auto;margin:.6rem 0}}
pre{font-size:1.1rem;line-height:1.6;white-space:pre-wrap;word-break:break-all;background:var(--soft);padding:1rem;border-radius:.7rem;user-select:all;border:1px dashed var(--accent)}
.check{display:flex;gap:.6rem;align-items:flex-start;font-weight:400}.check input{margin-top:.3rem;width:1.15rem;height:1.15rem;accent-color:var(--accent)}
</style></head><body data-state="${state}"><main>
${steps}<h1>${escape(trUi(language, title))}</h1><p>${escape(trUi(language, lead))}</p>${notice}${error}
${form}<p class="err" id="err" role="alert"></p><p class="err" id="nojs">${say(msg('This page could not finish loading. Reload it. If it happens again, turn off content blockers for this site and contact the operator.'))}</p><div id="after"></div>
<script type="application/json" id="words">${JSON.stringify(w).replace(/</g, '\\u003c')}</script>
<script src="/api/vault/lock.js"></script></main></body></html>`;
}

/** The page's script. Served from the app's own address, which the page's security policy allows. */
export function lockScript(): string {
  return `(()=>{try{
const W=JSON.parse(document.getElementById('words').textContent);
const $=(id)=>document.getElementById(id);
const state=document.body.dataset.state;
document.body.dataset.ready='1';
const err=(t)=>{$('err').textContent=t||''};
const post=async(url,body)=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||W.failed);return j};
const busy=(on)=>{const b=$('go');if(b){b.disabled=on;if(on)b.setAttribute('aria-busy','true');else b.removeAttribute('aria-busy');}};
if(state==='locked'){
  let keyfile=null,useRec=false;
  $('toggle').onclick=(e)=>{e.preventDefault();useRec=!useRec;$('l-pass').hidden=useRec;$('l-rec').hidden=!useRec;$('toggle').textContent=useRec?W.usePassphrase:W.recoveryKey;};
  const b64=(buf)=>{let s='';new Uint8Array(buf).forEach(x=>s+=String.fromCharCode(x));return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')};
  const unb64=(t)=>{t=t.replace(/-/g,'+').replace(/_/g,'/');while(t.length%4)t+='=';const s=atob(t);const a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a};
  const pk=$('passkey');
  const tap=async()=>{err('');pk.disabled=true;try{
    const o=await (await fetch('/api/vault/passkey/options')).json();
    if(!o.challenge)throw new Error(o.error||W.failed);
    const c=await navigator.credentials.get({publicKey:{challenge:unb64(o.challenge),rpId:o.rpId,userVerification:'required',allowCredentials:o.credentialIds.map(id=>({type:'public-key',id:unb64(id)})),extensions:{prf:{eval:{first:unb64(o.salt)}}}}});
    const prf=c.getClientExtensionResults().prf?.results?.first;
    if(!prf)throw new Error(W.passkeyUnsupported);
    const r=c.response;
    await post('/api/vault/unlock',{passkey:{credentialId:c.id,prf:b64(prf),response:{id:c.id,rawId:c.id,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(r.clientDataJSON),authenticatorData:b64(r.authenticatorData),signature:b64(r.signature),userHandle:r.userHandle?b64(r.userHandle):undefined}}}});
    location.reload();
  }catch(x){if(x.name!=='NotAllowedError')err(x.message);pk.disabled=false}};
  if(pk){pk.onclick=tap;if(window.PublicKeyCredential)tap();else pk.hidden=true;}
  $('file').onclick=(e)=>{e.preventDefault();$('keyfile').click();};
  $('keyfile').onchange=async()=>{const f=$('keyfile').files[0];if(!f)return;const buf=new Uint8Array(await f.arrayBuffer());let s='';buf.forEach(b=>s+=String.fromCharCode(b));keyfile=btoa(s);$('unlock').requestSubmit();};
  $('unlock').onsubmit=async(e)=>{e.preventDefault();err('');busy(true);try{
    await post('/api/vault/unlock',keyfile?{keyfile}:useRec?{recovery:$('rec').value}:{passphrase:$('pass').value});location.reload();
  }catch(x){err(x.message);keyfile=null;busy(false)}};
}else if(state==='interrupted'){
  $('resume').onsubmit=async(e)=>{e.preventDefault();err('');busy(true);try{await post('/api/vault/resume',{passphrase:$('pass').value});location.reload();}catch(x){err(x.message);busy(false)}};
}else if(state==='fresh'){
  const code=()=>$('code')?$('code').value:'';
  // The desktop app passes the setup code after "#" (never sent to a server), so nobody has to copy it from a log.
  {const m=location.hash.match(/^#setup=([0-9A-Za-z-]{1,40})$/);if(m&&$('code')){$('code').value=m[1];history.replaceState(null,'',location.pathname)}}
  if($('skip'))$('skip').onclick=async(e)=>{e.preventDefault();if(!confirm(W.skipWarning))return;err('');try{await post('/api/vault/setup',{skip:true,code:code()});location.reload();}catch(x){err(x.message)}};
  $('setup').onsubmit=async(e)=>{e.preventDefault();err('');if($('pass').value!==$('pass2').value){err(W.mismatch);return}busy(true);try{
    const r=await post('/api/vault/setup',{passphrase:$('pass').value,code:code()});
    $('setup').hidden=true;const a=$('after');
    const st=$('steps');if(st){const li=st.querySelectorAll('li');li[2].className='done';li[3].className='now';}
    a.innerHTML='<h2></h2><p></p><pre></pre><label class="check"><input type="checkbox" id="ok"> <span></span></label><button id="print" type="button" class="plain"></button><button id="next" type="button" disabled></button>'+(document.body.dataset.managed?'<div id="choices" hidden><p id="rh"></p><button id="restore" type="button"></button></div>':'');
    a.querySelector('h2').textContent=W.recoveryTitle;a.querySelector('p').textContent=W.recoveryHelp;a.querySelector('pre').textContent=r.recoveryKey;
    a.querySelector('label span').textContent=W.saved;$('print').textContent=W.print;$('next').textContent=W.done;
    if(document.body.dataset.managed){$('next').textContent=W.startBlank;$('rh').textContent=W.restoreHelp;$('restore').textContent=W.restore;$('restore').disabled=true;$('restore').onclick=()=>{location.assign('/#/settings')};$('choices').hidden=false;}
    $('ok').onchange=()=>{$('next').disabled=!$('ok').checked;if($('restore'))$('restore').disabled=!$('ok').checked};$('print').onclick=()=>window.print();$('next').onclick=()=>location.reload();
  }catch(x){err(x.message);busy(false)}};
}else if(state==='migrating'){
  const tick=async()=>{try{const s=await (await fetch('/api/vault/status')).json();
    if(s.state!=='migrating'){location.reload();return}
    const p=s.progress;if(p){const pct=p.phase==='done'?100:Math.min(99,Math.round(100*p.done/Math.max(1,p.total)));document.querySelector('.bar div').style.width=pct+'%';}
  }catch{}setTimeout(tick,1500)};tick();
}
}catch(x){document.body.dataset.ready='1';const e=document.getElementById('err');if(e)e.textContent=String(x&&x.message||x)}
})();`;
}
