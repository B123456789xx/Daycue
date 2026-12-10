// Empfohlen: eigener CORS-Proxy als kleiner Cloudflare Worker (Code und Anleitung: cloudflare-worker.js und README).
// Er wird vor den öffentlichen Gratis-Proxys versucht und muss die Ziel-Adresse als ?url=… annehmen,
// zum Beispiel: "https://mein-proxy.example.workers.dev/?url="
// Leer lassen, dann werden nur die öffentlichen Proxys benutzt.
export const config = {
  proxyUrl: "https://blue-wood-cc97.beat-loeffler.workers.dev/?url=",
};
