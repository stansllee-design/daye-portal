// 讓網站可以安裝到手機桌面；頁面優先抓最新內容，斷線時顯示上次的畫面
const C='daye-v5',SHELL=['/','/index.html','/icon.svg','/icon-192.png','/icon-maskable-512.png','/manifest.webmanifest'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))));self.clients.claim()});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/admin')||u.pathname.startsWith('/admin'))return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok&&!u.pathname.startsWith('/api/')){const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp))}return r})
    .catch(()=>caches.match(e.request).then(r=>r||caches.match('/'))));
});
