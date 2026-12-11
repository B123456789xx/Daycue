// cloudflare-worker.js — eigener, kleiner CORS-Proxy für DayCue (kostenlos bei Cloudflare)
//
// Warum? Die öffentlichen Gratis-Proxys werden von YouTube oft mit einer Cookie-Abfrage oder gar nicht
// bedient. Dieser Worker schickt die Anfrage mit Zustimmungs-Cookie los und reicht die Antwort durch.
// Er erlaubt nur YouTube-Adressen, kann also nicht als offener Proxy missbraucht werden.
//
// Einrichten (ca. 5 Minuten), Schritt für Schritt steht es in der README:
//   dash.cloudflare.com → Workers & Pages → Create → Hello World → Deploy → Edit code → diesen Code einfügen → Deploy.
//   Die Worker-Adresse dann in config.js eintragen:  proxyUrl: "https://NAME.DEIN-KONTO.workers.dev/?url="

const ALLOWED_HOSTS = new Set(["www.youtube.com", "youtube.com", "m.youtube.com"]);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "*",
};

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (request.method !== "GET") return new Response("Nur GET erlaubt", { status: 405, headers: CORS });

    let target;
    try {
      target = new URL(new URL(request.url).searchParams.get("url") ?? "");
    } catch {
      return new Response("Parameter ?url= fehlt oder ist ungültig", { status: 400, headers: CORS });
    }
    if (target.protocol !== "https:" || !ALLOWED_HOSTS.has(target.hostname)) {
      return new Response("Nur YouTube-Adressen erlaubt", { status: 403, headers: CORS });
    }

    const upstream = await fetch(target.toString(), {
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        "accept-language": "de-DE,de;q=0.9,en;q=0.8",
        // Zustimmung zur Cookie-Abfrage, sonst bekommt man in der EU die Abfrageseite statt der Kanalseite
        cookie: "SOCS=CAI; CONSENT=YES+1",
      },
      // Nur gute Antworten 5 Minuten zwischenspeichern. Früher wurde auch YouTubes „Sorry…“-Sperrseite
      // gespeichert, dann blieb ein Kanal 5 Minuten lang kaputt, selbst wenn YouTube längst wieder antwortete.
      cf: { cacheTtlByStatus: { "200-299": 300, "400-599": 0 }, cacheEverything: true },
    });

    const headers = new Headers(CORS);
    headers.set("content-type", upstream.headers.get("content-type") ?? "text/plain; charset=utf-8");
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
