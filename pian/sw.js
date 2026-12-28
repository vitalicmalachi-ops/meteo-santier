/* Ține pianul la îndemână și fără internet. Versiunea se schimbă la fiecare actualizare. */
const V='pian-ebd15580ae',PRE=["./", "limbi.js", "melodii.js", "piesa.js", "ureche.js", "manifest.webmanifest", "icon-192.png", "piese/index.json", "font/nunito.css", "font/nunito-cyrillic-600.woff2", "font/nunito-cyrillic-700.woff2", "font/nunito-cyrillic-800.woff2", "font/nunito-cyrillic-900.woff2", "font/nunito-latin-600.woff2", "font/nunito-latin-700.woff2", "font/nunito-latin-800.woff2", "font/nunito-latin-900.woff2", "font/nunito-latin-ext-600.woff2", "font/nunito-latin-ext-700.woff2", "font/nunito-latin-ext-800.woff2", "font/nunito-latin-ext-900.woff2", "sunet/24.mp3", "sunet/30.mp3", "sunet/36.mp3", "sunet/42.mp3", "sunet/48.mp3", "sunet/54.mp3", "sunet/57.mp3", "sunet/60.mp3", "sunet/63.mp3", "sunet/66.mp3", "sunet/69.mp3", "sunet/72.mp3", "sunet/75.mp3", "sunet/78.mp3", "sunet/81.mp3", "sunet/87.mp3", "sunet/93.mp3", "sunet/99.mp3"];
self.addEventListener('install',e=>e.waitUntil(caches.open(V).then(c=>c.addAll(PRE.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V&&x.startsWith('pian-')).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin)return;
 const pagina=e.request.mode==='navigate'||/\.js$/.test(u.pathname);
 /* pagina și codul: întâi de pe internet, ca actualizările să ajungă; sunetele și piesele: întâi din telefon */
 e.respondWith(caches.open(V).then(async c=>{const gasit=()=>c.match(e.request,{ignoreSearch:true});
  if(!pagina){const g=await gasit();if(g)return g}
  try{const r=await(pagina?fetch(e.request.url,{cache:'no-cache'}):fetch(e.request));if(r.ok)c.put(e.request,r.clone());return r}catch(x){const g=await gasit()||(e.request.mode==='navigate'&&await c.match('./'));if(g)return g;throw x}}))});
