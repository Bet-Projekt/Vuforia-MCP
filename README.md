# Vuforia Studio MCP

Lokaler stdio-MCP mit eigenem sichtbarem Chromium-Fenster: Studio bedienen, JavaScript ausführen, Ansichtscode sichern und über den Studio-Editor speichern.

## Installation (Windows / PowerShell)

```powershell
git clone https://github.com/Bet-Projekt/Vuforia-MCP.git
cd Vuforia-MCP
npm.cmd ci
npm.cmd run browser:install
npm.cmd run build
```

Node.js >= 22 erforderlich. Vuforia Studio selbst starten und prüfen, dass `http://localhost:3000` im Browser erreichbar ist.

## MCP-Konfiguration

In einem MCP-Client den Server als lokalen stdio-Prozess eintragen. Für Codex kann folgender Abschnitt in der Benutzerkonfiguration `~/.codex/config.toml` ergänzt werden (bestehende Konfiguration erhalten):

```toml
[mcp_servers.vuforia_studio]
command = "C:\\Program Files\\nodejs\\node.exe"
args = ["C:\\Pfad\\zu\\Vuforia-MCP\\dist\\server.js"]
startup_timeout_sec = 20
tool_timeout_sec = 60
```

Den Beispielpfad `C:\Pfad\zu\Vuforia-MCP` durch den absoluten Pfad zum geklonten Repository ersetzen.

Das separate `mcp-config.example.json` zeigt das übliche JSON-Format für andere Clients. Danach den Client neu verbinden und `studio_connect` aufrufen. `npm start` allein verbindet noch keinen MCP-Client.

## Werkzeuge

| Tool | Verwendung |
|---|---|
| `studio_connect` | Verbinden; Seiten-IDs und Frame-Indizes abrufen; nach geschlossenem Browser erneut verbinden |
| `studio_inspect` | Sichtbare Texte, Elemente, Seiten/Frames; optional PNG-Screenshot |
| `studio_action` | `click`, `fill`, `select`, `press`, `reload`; CSS-Selektor oder exakte `role` und `name` |
| `studio_evaluate` | Funktionsausdruck im gewählten Seiten-/Framekontext ausführen, optional JSON-Argument |
| `studio_logs` | Konsolen- und Fehlerpuffer; `after` nimmt den letzten `cursor` |
| `studio_read_code` | Ansicht wie `Startseite` oder `Startseite.js` öffnen; Code, `hash` und `projectUrl` lesen |
| `studio_write_code` | Code ersetzen; `expectedHash` und `projectUrl` aus dem letzten Lesen übernehmen |
| `studio_preview` | Vorschau-Schaltfläche betätigen oder zuvor geöffnete Vorschauseite aktualisieren |

Beispiel für `studio_evaluate`:

```json
{ "pageId": "ID-aus-studio_connect", "code": "async (arg) => ({ title: document.title, value: arg })", "argument": 42 }
```

`frame` ist optional und entspricht dem Index aus `studio_inspect`. Nach einer Navigation Indizes erneut prüfen. Code läuft im Browser, ohne Zugriff auf Node.js. Ein Evaluate-Timeout schließt die Zielseite, um auch Endlosschleifen zu stoppen. Bereits ausgelöste Seiteneffekte werden dadurch nicht rückgängig gemacht.

## Dauerhafte Codeänderungen

1. Projekt über die Oberfläche öffnen; vor einem Projektwechsel offene manuelle Änderungen speichern.
2. `studio_read_code` mit dem tatsächlichen Ansichtsnamen aufrufen.
3. `studio_write_code` mit vollständigem neuem Code, gelesenem Hash und Projekt-URL aufrufen.
4. Nur `verified: true` bedeutet, dass der Code nach Speichern und Neuladen erneut gelesen wurde und übereinstimmt.

Sicherungen enthalten vorherigen Code, URL und Zeitpunkt und liegen unter `.studio-mcp/backups`. Es gibt keine automatischen Schreibzugriffe auf `Documents/VuforiaStudio/Projects`. Bei Speicherfehlern wird nicht automatisch zurückgeschrieben: die Fehlermeldung nennt die Sicherung, und der Zustand muss im Editor geprüft werden. Neuladen nach dem Speichern kann andere ungespeicherte manuelle Editoränderungen verwerfen; dieses Fenster während eines Schreibvorgangs nicht parallel bearbeiten.

Unterstützt werden zugängliche CodeMirror-, Ace- und Monaco-Editorinstanzen. Ein normales Textfeld mit `data-studio-code` dient der Testoberfläche. Genau ein sichtbarer Code-Editor wird vorausgesetzt. Standardmäßig werden Buttons mit dem Namen `Save`/`Speichern` und `Preview`/`Vorschau` gesucht. Bei abweichender Studio-Version passende CSS-Selektoren setzen:

```toml
[mcp_servers.vuforia_studio.env]
STUDIO_SAVE_SELECTOR = "button[title='Save']"
STUDIO_PREVIEW_SELECTOR = "button[title='Preview']"
```

Die Selektoren sind Beispiele und müssen zur tatsächlichen Oberfläche passen. Ein nicht erkannter Editor oder fehlender Save-Button führt zum Abbruch. Editor und Save-Verhalten sind derzeit **noch nicht an dieser Studio-Installation verifiziert**: localhost:3000 war während der Entwicklung nicht erreichbar. Insbesondere Angular-Bindings und verzögertes Speichern müssen im Testprojekt geprüft werden. Der erste Live-Test soll an einem eigens angelegten, entbehrlichen Studio-Projekt erfolgen.

## Konfiguration und Grenzen

- `STUDIO_URL`: standardmäßig `http://localhost:3000`; nur lokale HTTP-Adressen.
- `STUDIO_DATA_DIR`: optional absoluter Pfad für Browserprofil und Sicherungen, standardmäßig `.studio-mcp` neben dem Server.
- `STUDIO_HEADLESS=1`: für automatisierte Prüfungen; im Alltag bleibt das Fenster sichtbar.
- Oberflächenaktionen laufen seriell. Navigationen auf andere Origins werden blockiert; externe Vorschau-Origins werden in v1 nicht unterstützt.
- Beliebiges Browser-JavaScript ist mächtig: es kann Studio-Daten verändern und Netzwerkanfragen auslösen. Die Origin-Prüfung ist keine Sandbox für ausgeführten Code. Nur einem vertrauenswürdigen lokalen MCP-Client zugänglich machen.
- Keine Veröffentlichungsautomatik, kein Shell-Tool. Allgemeine Klicks und JavaScript können dennoch destruktive Studio-Aktionen auslösen; nur auf entsprechenden Benutzerauftrag verwenden.
- Konsole: maximal 1000 Einträge; Texte und Ergebnisse sind begrenzt. Profil, Sicherungen und Logs können vertrauliche Projektdaten enthalten; nicht committen.

## Prüfungen

```powershell
npm.cmd test
```

Prüft stdio-Handshake, Tool-Schemas, unerreichbares Studio sowie mit echtem Headless-Chromium auf einer lokalen Testseite: Bedienung, Frames, Screenshot, asynchrones JavaScript, Konsole, Sicherung, Persistenzprüfung, Konflikte, Vorschau, Timeout und Wiederverbindung. Die Tests ändern keine bestehenden Vuforia-Projekte.
