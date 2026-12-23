# Lights einrichten

Einmal etwa 10 Minuten. Danach reicht es, Lights und VirtualDJ zu öffnen.

## 1. Lights installieren

1. Die neueste `Lights-x.y.z.dmg` unter [Releases](https://github.com/elehess/lights/releases/latest) laden, öffnen und **Lights** auf **Programme** ziehen.
2. Lights öffnen. macOS blockiert es beim ersten Mal: **Systemeinstellungen → Datenschutz & Sicherheit → ganz unten „Dennoch öffnen“**.
3. Falls Lights danach fragt: **Google Chrome** und die **Apple-Befehlszeilen-Werkzeuge** installieren, dann Lights nochmal öffnen.

## 2. Dem Assistenten folgen

Beim ersten Öffnen führt Lights dich durch zwei Schritte:

1. **VirtualDJ verbinden.** VirtualDJ kurz beenden, **Einrichten** klicken, dann **VirtualDJ öffnen**. Ab jetzt verbindet es sich von selbst.
2. **Songbibliothek wählen.** Den Ordner mit deiner Musik auswählen und den Zugriff erlauben.

Den Assistenten findest du später unter **Geräte → Einrichtung**.

**LINK AN musst du nach jedem Start von VirtualDJ einmal drücken.** Du findest es in VirtualDJ bei den Pads auf der Seite **LIGHTS SETUP**. Dann steht oben in Lights „VirtualDJ · 2 Decks“, und Lights kennt beide Decks, die Fader und die Position im Song. Auf den Seiten **LIGHTS A** und **LIGHTS B** liegen die Lichteffekte.

## 3. Lichter verbinden

1. Lampen einschalten und die NEEWER-App am Handy ganz schließen. Sonst hält sie die Verbindung fest.
2. In Lights oben rechts auf **Geräte** und das Setup wählen: Klein (1), Mittel (3) oder Groß (6).
3. Bei jeder Lampe **Verbinden** drücken und sie in der Liste auswählen. Fragt macOS nach Bluetooth für Chrome: erlauben.

**Prüfen:** Neben der Lampe steht „verbunden“ statt „Simulator“.

## Wenn etwas nicht geht

| Problem | Lösung |
|---|---|
| Oben steht „Demo“ oder „Frei“ | Läuft ein Song? Sonst **Geräte → Einrichtung** öffnen und VirtualDJ neu starten. |
| „VirtualDJ“, aber nicht „2 Decks“ | **LINK AN** drücken (Schritt 2). |
| Lampe taucht nicht in der Liste auf | NEEWER-App schließen, Lampe aus- und einschalten, näher an den Mac. |
| Song wird nicht erkannt | Den Song einmal in VirtualDJ laden, damit er analysiert wird. |

## VirtualDJ von Hand einrichten

Nur nötig, falls der Assistent nicht weiterkommt.

1. In VirtualDJ unter **Einstellungen → Optionen** nach `os2l` suchen: **os2l** auf `yes`, **os2lDirectIp** auf `127.0.0.1:8765`.
2. VirtualDJ beenden und die drei Dateien aus dem Ordner [vdj](vdj) nach `~/Library/Application Support/VirtualDJ/Pads` legen.
3. VirtualDJ wieder öffnen.

Handy als Fernbedienung und Updates: siehe [README](README.md).
