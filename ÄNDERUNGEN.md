# Änderungen (dritte Runde, 12.12.2026)

## Neu
- **Vorab-Abruf per GitHub Actions:** `.github/workflows/pages.yml` und `scripts/fetch-feeds.mjs` holen alle 2 Stunden die Videos
  aller Stammkanäle samt Länge und Aufrufen und veröffentlichen sie als `feeds.json`. Die App lädt dadurch in etwa einer Sekunde,
  auf jedem Gerät gleich, ohne Cloudflare und ohne öffentliche Proxys. Die Längen kommen mit einer Abfrage pro Kanal (Test: alle
  52 Kanäle in 12 Sekunden, 737 von 741 Längen). Die Proxys bleiben als Ausweichweg.
- **Einmalig nötig:** Settings → Pages → Source auf „GitHub Actions“ stellen (siehe README → Veröffentlichen).
- **Neue Stammkanäle für alle Geräte:** Ein in `selection.js` ergänzter Kanal erscheint beim nächsten Öffnen überall; entfernte
  Kanäle bleiben entfernt. Kanäle außerhalb des Vorab-Abrufs sind in den Einstellungen markiert.

## Korrigiert
- **Doppeltes Kontingent lag auf Freitag statt Samstag** (die Liste beginnt mit Sonntag). Die unveränderte Standardeinstellung
  wird automatisch auf Samstag umgestellt; eigene Werte bleiben.
- **Helles Farbschema blitzte beim Öffnen kurz dunkel auf.** Wird jetzt vor dem ersten Zeichnen gesetzt.
- **Cloudflare-Worker** speichert YouTube-Fehlerseiten nicht mehr 5 Minuten zwischen. Wirkt erst, wenn du den Code in
  `cloudflare-worker.js` bei Cloudflare neu einfügst und auf Deploy klickst.
- `sw.js`: Cache-Version erhöht.
