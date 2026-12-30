import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// Only production build artifacts are cached. A new cache is ready in full before activation.
const list = (dir) => readdirSync(dir, {withFileTypes:true}).flatMap(entry =>
  entry.isDirectory() ? list(join(dir,entry.name)) : [join(dir,entry.name)])
const files = list('dist').map(path=>path.slice(5).replaceAll('\\','/')).filter(path=>path!=='sw.js')
const hash = createHash('sha256').update(readFileSync(new URL(import.meta.url)))
files.forEach(file=>hash.update(file).update(readFileSync(join('dist',file))))
writeFileSync('dist/sw.js', `
const prefix = 'finday:' + self.registration.scope + ':'
const version = prefix + '${hash.digest('hex').slice(0,16)}'
const resources = ${JSON.stringify(files)}.map(path=>new URL(path,self.registration.scope).href)
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache=>cache.addAll(resources)))
})
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key =>
    key.startsWith(prefix) && key !== version).map(key=>caches.delete(key)))).then(()=>self.clients.claim()))
})
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const page = request.mode==='navigate' && request.url.startsWith(self.registration.scope)
  const url = page ? new URL(new URL(request.url).pathname === new URL('dropbox.html', self.registration.scope).pathname
    ? 'dropbox.html' : 'index.html', self.registration.scope).href : request.url
  if (resources.includes(url)) event.respondWith(caches.open(version).then(async cache =>
    (await cache.match(url)) || fetch(request)))
})
`)
