# Änderungen (zweite Runde)

## Dateien ersetzen
`app.js`, `app.css`, `youtube-feed.js`, `sw.js`, `config.js`, `README.md`

## Neu
`cloudflare-worker.js` (Code für den eigenen Proxy, siehe README → „Eigener Proxy")

## Was sich ändert
- **Kanäle per @Name / Link hinzufügen:** Proxys werden jetzt gestaffelt statt nacheinander angefragt (schneller, zwei weitere
  Ausweich-Proxys), die Kanalseite wird mit Cookie-Abfrage-Umgehung geladen, und die Fehlermeldung nennt den Ausweg (Kanal-ID).
  Dauerhaft zuverlässig wird es mit dem eigenen Proxy aus `cloudflare-worker.js`.
- **Videolänge auf der Karte:** kleine durchsichtige Pille unten rechts im Vorschaubild. Die Länge kommt jetzt von einem
  unsichtbaren Player, nicht mehr über die Proxys.
- **Aufrufe, Likes und Dislikes** direkt auf den Karten, ohne den Hinweis „geschätzt".
- **Handy:** Kopfzeile bricht um statt überzulaufen, größere Tippflächen, Statistik unten in zwei Spalten, Einstellungen passen
  auf den Bildschirm, und iOS zoomt beim Tippen in Eingabefelder nicht mehr hinein.
- `sw.js`: Cache-Version erhöht, damit das Update auch in der installierten App ankommt.
