# DayCue (GitHub Pages)

Bewusste tägliche Videoauswahl ohne Endlos-Feed — läuft komplett im Browser, gehostet über GitHub Pages
(macOS, iOS, Android, installierbar als App).

## So funktioniert es
- **Tagesauswahl:** Pro Tag eine feste Auswahl (Standard: 5 Vorschläge) aus deinen Kanälen. Je Wochentag legst du fest,
  wie viele Videos du wählen darfst (`0` = YouTube-freier Tag). Danach ist der Rest des Tages gesperrt.
- **Kanäle:** 52 Stammkanäle beim ersten Start (`selection.js`, `savedChannels`). Danach gilt deine gespeicherte Liste:
  Entfernte Kanäle bleiben entfernt. Neue Kanäle per @Name, Link oder Channel-ID.
- **Vorschaukarten:** Jede Karte zeigt unten rechts auf dem Bild die Videolänge, darunter Aufrufe, Likes und Dislikes.
  Die Länge liest ein unsichtbarer Player aus, der nichts abspielt. Likes und Dislikes kommen von *Return YouTube Dislike*.
- **Videolänge:** Die Längenbegrenzung wird vor der Auswahl geprüft; zu lange Videos werden ersetzt. Die App wartet dafür
  höchstens ein paar Sekunden. Videos, deren Länge bis dahin unbekannt ist, werden nicht aussortiert.
- **Neu mischen:** 1× pro Tag. Der Versuch zählt erst, wenn die neue Auswahl wirklich geladen wurde.
- **Für morgen merken:** Ein Video aus der Merkliste erscheint frühestens am Tag nach dem Merken (eins pro Tag, der am
  längsten nicht gezeigte zuerst) und bleibt auf der Liste, bis du es wählst.
- **Schutz der Einstellungen:** Kontingent, Sperrzeit, Videolänge und Tagessperre lassen sich nur ändern, wenn du
  „Änderung anfragen" klickst, 3 Tage wartest und dann innerhalb von 24 Stunden speicherst.
- **Streak:** Zählt die Tage seit dem Start bzw. seit dem letzten Rückfall. Warst du doch bei YouTube, tippe unten auf
  „Doch YouTube geschaut". Dann beginnt der Streak morgen von vorn.
- **Zeitzone:** Tageswechsel und Sperrzeit richten sich immer nach deutscher Zeit (Europa/Berlin).

## Veröffentlichen
1. Repository auf GitHub hochladen (GitHub Desktop → *Publish repository*).
2. Auf github.com: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
3. Die App liegt danach unter `https://<dein-name>.github.io/<repo-name>/`.

## Eigener Proxy (empfohlen, kostenlos, ca. 5 Minuten)
Damit klappt das Hinzufügen von Kanälen per @Name oder Link zuverlässig. Der Proxy ist ein winziges Cloudflare-Programm, das nur
YouTube-Adressen weiterreicht.
1. Kostenloses Konto auf dash.cloudflare.com anlegen und einloggen.
2. **Workers & Pages → Create → Hello World → Deploy.**
3. **Edit code**, den ganzen Inhalt löschen und den Inhalt von `cloudflare-worker.js` aus diesem Repo einfügen, dann **Deploy**.
4. Die Adresse des Workers kopieren (sieht aus wie `https://name.konto.workers.dev`).
5. In `config.js` eintragen: `proxyUrl: "https://name.konto.workers.dev/?url="` (das `/?url=` am Ende nicht vergessen), speichern,
   per GitHub Desktop committen und pushen.

Ohne eigenen Proxy geht immer noch: die Kanal-ID (`UC…`) oder einen Link mit `/channel/UC…` einfügen. Die ID findest du auf
dem Desktop in YouTube auf der Kanalseite unter der Beschreibung (*Mehr → Kanal teilen → Kanal-ID kopieren*).

## Daten & Grenzen
- **Alles liegt lokal im Browser** (IndexedDB + localStorage), nichts wird an einen Server geschickt. Jedes Gerät hat
  deshalb seinen eigenen Stand. Mit *Einstellungen → Backup* kannst du Watchlist, Merkliste, Kanäle und Streak übertragen.
- **Safari/iOS** löscht Webseiten-Daten nach 7 Tagen ohne Nutzung, außer die App ist zum Home-Bildschirm hinzugefügt.
  Also: *Teilen → Zum Home-Bildschirm*.
- **Kanal-Feeds** kommen über öffentliche CORS-Proxys (allorigins, corsproxy.io, codetabs u. a.), weil YouTube Browser-Zugriffe
  auf die Feeds blockiert. Die Proxys werden gestaffelt angefragt; die erste brauchbare Antwort gewinnt. Diese Dienste können
  trotzdem ausfallen. **Besonders Kanalseiten (für @Name und Links ohne `/channel/UC…`) scheitern oft**, weil YouTube
  EU-Besuchern dort eine Cookie-Abfrage statt der Seite zeigt. Wer das dauerhaft loswerden will, richtet den eigenen Proxy ein
  (nächster Abschnitt).
- **Ladezeit:** DayCue lädt pro Tag nur so viele Kanäle, wie für die Auswahl nötig sind (mehrere gleichzeitig, es wird nicht
  auf Nachzügler gewartet), und merkt sich die Feeds bis zum Tagesende. Außerdem merkt sich die App 6 Stunden lang, welcher Proxy
  schnell war, und fragt den als Ersten. Antwortet bei den ersten 8 Kanälen gar nichts, bricht sie mit einer Meldung ab, statt
  minutenlang weiterzuprobieren. Die öffentlichen Proxys sind der Engpass: Mit dem eigenen Proxy (oben) lädt die Auswahl in
  etwa 1 bis 2 Sekunden.
- Like/Dislike-Zahlen stammen von *Return YouTube Dislike* und sind Schätzungen.
- Der Streak und die Sperre sind Selbstverpflichtung: Wer die Website-Daten löscht, setzt alles zurück.

## Dateien
| Datei | Aufgabe |
|---|---|
| `index.html`, `app.css` | Oberfläche |
| `app.js` | Steuerung: Auswahl, Player, Einstellungen |
| `selection.js` | Stammkanäle, Auswahl-Logik, 3-Tage-Fenster |
| `day-store.js` | Speichern/Laden, Tageskontingent, Sperre, Streak |
| `youtube-feed.js` | Kanäle, Feeds und Videodaten über Proxys |
| `config.js` | Optionaler eigener Proxy |
| `cloudflare-worker.js` | Code für den eigenen Proxy (wird bei Cloudflare eingefügt, nicht von der App geladen) |
| `sw.js`, `app.webmanifest` | Offline-Hülle und Installation als App |
