'use strict';
/*
 * Service worker d'Efere : l'application web s'ouvre même sans Internet.
 *
 * - À l'installation, copie les fichiers de l'application listés dans
 *   efere_precache.json (généré par tool/precache_web.py à la compilation,
 *   avec une empreinte par fichier) : seuls les fichiers modifiés depuis la
 *   version précédente sont retéléchargés.
 * - Pages (navigation) : réseau d'abord, copie de index.html sans réseau
 *   (toutes les adresses de l'app, ex. /credit, sont servies par index.html).
 * - Fichiers de l'app : copie d'abord, réseau sinon (et mise en copie).
 * - Polices Google : copie gardée dès la première utilisation.
 * - Appels au serveur (API) : jamais interceptés.
 * - efere_version.json (numéro de la version en ligne) : jamais en copie,
 *   pour que l'application détecte une mise à jour.
 */
const VERSION = 'fbeb87ebf552';
const CACHE_APP = 'efere-app';
const CACHE_TEMP = 'efere-app-temp';
const CACHE_POLICES = 'efere-polices';
const CLE_EMPREINTES = '__efere_empreintes__';
const ORIGINES_POLICES = ['https://fonts.gstatic.com', 'https://fonts.googleapis.com'];

const base = new URL('./', self.registration.scope);
const url = (chemin) => new URL(chemin, base).toString();

async function lireEmpreintes(cache) {
  try {
    const r = await cache.match(url(CLE_EMPREINTES));
    return r ? await r.json() : {};
  } catch (e) {
    return {};
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const reponse = await fetch(url('efere_precache.json?v=' + VERSION), { cache: 'no-store' });
    const fichiers = await reponse.json(); // { "chemin": "empreinte" }
    const app = await caches.open(CACHE_APP);
    const anciennes = await lireEmpreintes(app);
    const temp = await caches.open(CACHE_TEMP);
    // Moteur graphique : seule la version que ce navigateur utilise (même test
    // que Flutter) ; l'autre serait copiée à sa première utilisation.
    const chromium = !!(self.Intl && Intl.v8BreakIterator && Intl.Segmenter);
    for (const [chemin, empreinte] of Object.entries(fichiers)) {
      if (chemin.startsWith('canvaskit/chromium/') ? !chromium
          : chemin.startsWith('canvaskit/') && chromium) continue;
      const cle = url(chemin);
      if (anciennes[chemin] === empreinte && await app.match(cle)) continue; // inchangé
      const r = await fetch(cle, { cache: 'reload' });
      if (!r.ok) throw new Error('Échec de copie : ' + chemin);
      await temp.put(cle, r);
    }
    await temp.put(url(CLE_EMPREINTES), new Response(JSON.stringify(fichiers)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const app = await caches.open(CACHE_APP);
    const temp = await caches.open(CACHE_TEMP);
    const nouvelles = await lireEmpreintes(temp);
    // Fichiers nouveaux ou modifiés : de la copie temporaire vers la copie de l'app.
    for (const requete of await temp.keys()) {
      await app.put(requete, await temp.match(requete));
    }
    await caches.delete(CACHE_TEMP);
    // Fichiers retirés de l'application : supprimés de la copie.
    const attendus = new Set(Object.keys(nouvelles).map(url));
    attendus.add(url(CLE_EMPREINTES));
    for (const requete of await app.keys()) {
      if (!attendus.has(requete.url)) await app.delete(requete);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const requete = event.request;
  if (requete.method !== 'GET') return;
  const adresse = new URL(requete.url);

  // Polices Google : copie d'abord.
  if (ORIGINES_POLICES.includes(adresse.origin)) {
    event.respondWith(copieDabord(requete, CACHE_POLICES, true));
    return;
  }
  // Autres domaines (API Efere, Supabase…) : jamais touchés.
  if (adresse.origin !== self.location.origin) return;

  // Numéro de la version en ligne : toujours le réseau.
  if (adresse.pathname.endsWith('/efere_version.json')) return;

  // Pages : réseau d'abord, index.html en copie sans réseau.
  if (requete.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const r = await fetch(requete);
        if (r.ok) {
          const app = await caches.open(CACHE_APP);
          await app.put(url('index.html'), r.clone());
        }
        return r;
      } catch (e) {
        const copie = await caches.match(url('index.html')) || await caches.match(url('./'));
        return copie || Response.error();
      }
    })());
    return;
  }

  // Fichiers de l'application : copie d'abord.
  event.respondWith(copieDabord(requete, CACHE_APP, false));
});

async function copieDabord(requete, nomCache, opaqueAccepte) {
  const cache = await caches.open(nomCache);
  const sansParametre = requete.url.split('?')[0];
  const copie = await cache.match(requete) || await cache.match(sansParametre);
  if (copie) return copie;
  try {
    const r = await fetch(requete);
    if (r.ok || (opaqueAccepte && r.type === 'opaque')) {
      await cache.put(requete, r.clone());
    }
    return r;
  } catch (e) {
    return Response.error();
  }
}
