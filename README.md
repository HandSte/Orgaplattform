# Essentia

**Alles Wesentliche. Ein Ort.**

Professionelle Kanban-/Projektplattform für Teams. Die Web-App basiert auf Next.js mit Supabase als gemeinsamem Backend; die Datenbasis ist für Android/iOS-Clients vorbereitet.

## Aktueller Stand

- Next.js + TypeScript
- Supabase Auth (E-Mail/Passwort)
- Boards, Listen und Karten
- Rollenmodell: owner, admin, member, viewer
- Row Level Security (RLS)
- Supabase Realtime für Listen, Karten, Checklisten, Kommentare, Anhänge und Benachrichtigungen
- Kollaborative Board-Arbeitsfläche mit Board-Leiste und Detailseitenleiste
- Direktes Hinzufügen bereits vorhandener Teammitglieder zu Boards
- GitHub → Vercel Deployment
- responsive Web-Oberfläche

## Lokale Einrichtung

```bash
npm install
npm run dev
```

Benötigte Umgebungsvariablen:

```env
NEXT_PUBLIC_SUPABASE_URL=https://btfqvxoaawpgrlstkthn.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<Supabase-Publishable-Key>
```

Die Datei `.env.example` enthält die Platzhalter. Niemals Service-Role-Keys oder Passwörter committen.

## Deployment

Das technische Repository `HandSte/Orgaplattform` ist mit dem Vercel-Projekt verbunden. Commits auf `main` können dadurch automatisch als Production Deployment gebaut werden.

In Vercel müssen einmalig die beiden `NEXT_PUBLIC_SUPABASE_*` Variablen für die Production-Umgebung hinterlegt werden.

## Datenbank

Die aktuelle Supabase-Struktur ist unter `supabase/migrations/20260911_initial_orgaplattform_schema.sql` versioniert. Das Produktionsprojekt wurde bereits mit der entsprechenden initialen Struktur eingerichtet.

## Branding

Die Anwendung wird als **Essentia** geführt. Das bereitgestellte Essentia-Logo ist als `public/essentia-logo.png` Bestandteil der Oberfläche und wird nicht durch ein generiertes Ersatzmotiv ersetzt.


## Essentia Desktop für Windows

Die Windows-Desktop-App basiert auf Tauri 2 und öffnet die bestehende, gehostete Essentia-Anwendung in einem eigenen Programmfenster. Anmeldung, Daten und Echtzeit-Synchronisierung laufen weiterhin über dieselbe Essentia-Webanwendung und dasselbe Supabase-Projekt.

### Windows-Installer bauen

Der Workflow `.github/workflows/desktop-windows.yml` baut einen NSIS-Installer für Windows 10/11. Er kann in GitHub Actions manuell gestartet werden oder läuft automatisch bei Änderungen an der Tauri-Konfiguration bzw. am Essentia-App-Logo.

Das fertige Installationsprogramm wird als GitHub Actions Artifact `Essentia-Windows-Installer` bereitgestellt. Die App benötigt aktuell eine Internetverbindung; Offline-Betrieb ist nicht Bestandteil dieser ersten Desktop-Ausbaustufe.

Die Installer-Builds sind zunächst nicht code-signiert. Windows kann deshalb beim Start des Installers eine SmartScreen-Warnung anzeigen.
