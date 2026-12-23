# Lights einrichten

Einmal etwa 10 Minuten. Danach reicht es, Lights und VirtualDJ zu öffnen.

## 1. Lights installieren

1. Die neueste `Lights-x.y.z.dmg` unter [Releases](https://github.com/elehess/lights/releases/latest) laden, öffnen und **Lights** auf **Programme** ziehen.
2. Lights öffnen. macOS blockiert es beim ersten Mal: **Systemeinstellungen → Datenschutz & Sicherheit → ganz unten „Dennoch öffnen“**.
3. Falls Lights danach fragt: **Google Chrome** und die **Apple-Befehlszeilen-Werkzeuge** installieren, dann Lights nochmal öffnen.

## 2. VirtualDJ verbinden

1. In VirtualDJ **Einstellungen → Optionen** öffnen und oben nach `os2l` suchen.
2. **os2l** auf `yes` stellen.
3. **os2lDirectIp** auf `127.0.0.1:8765` stellen.
4. VirtualDJ einmal neu starten. Lights muss dabei offen sein.

**Prüfen:** einen Song abspielen. Oben in Lights steht jetzt „VirtualDJ“ statt „Demo“ oder „Frei“, und die Punkte laufen im Takt.

Ab jetzt verbindet sich VirtualDJ von selbst.

## 3. LINK und Licht-Pads hinzufügen

Ohne LINK bekommt Lights nur den Beat und den Song aus dem Verlauf. Mit LINK kennt es beide Decks, die Fader und die genaue Position im Song. Das brauchst du für eigene Shows.

1. VirtualDJ beenden.
2. Aus dem Ordner [vdj](vdj) die drei Dateien `LIGHTS A.xml`, `LIGHTS B.xml` und `LIGHTS SETUP.xml` laden.
3. Im Finder **⇧⌘G** drücken, `~/Library/Application Support/VirtualDJ` eingeben und die Dateien in den Ordner **Pads** legen. Gibt es ihn nicht, einfach anlegen.
4. VirtualDJ öffnen und bei den Pads die Seite **LIGHTS SETUP** auswählen.
5. **LINK AN** drücken.

**Prüfen:** In Lights steht oben „VirtualDJ · 2 Decks“.

**LINK AN musst du nach jedem Start von VirtualDJ einmal drücken.** Auf den Seiten **LIGHTS A** und **LIGHTS B** liegen die Lichteffekte (Strobe, Blackout, Wave …).

## 4. Lichter verbinden

1. Lampen einschalten und die NEEWER-App am Handy ganz schließen. Sonst hält sie die Verbindung fest.
2. In Lights oben rechts auf **Geräte** und das Setup wählen: Klein (1), Mittel (3) oder Groß (6).
3. Bei jeder Lampe **Verbinden** drücken und sie in der Liste auswählen. Fragt macOS nach Bluetooth für Chrome: erlauben.

**Prüfen:** Neben der Lampe steht „verbunden“ statt „Simulator“.

## 5. Eigene Songs

Die Songliste kommt aus VirtualDJ. Damit der Editor deine Songs auch abspielen kann: **Bibliothek → unten links „Songordner wählen“** und deinen Musikordner auswählen.

## Wenn etwas nicht geht

| Problem | Lösung |
|---|---|
| Oben steht „Demo“ oder „Frei“ | Läuft ein Song? Sonst Schritt 2 prüfen und VirtualDJ neu starten. |
| „VirtualDJ“, aber nicht „2 Decks“ | **LINK AN** drücken (Schritt 3). |
| Lampe taucht nicht in der Liste auf | NEEWER-App schließen, Lampe aus- und einschalten, näher an den Mac. |
| Song wird nicht erkannt | Den Song einmal in VirtualDJ laden, damit er analysiert wird. |

Handy als Fernbedienung und Updates: siehe [README](README.md).
