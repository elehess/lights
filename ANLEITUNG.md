# Lights einrichten

Einmal etwa 10 Minuten. Danach reicht es, Lights und VirtualDJ zu öffnen.

## 1. Lights installieren

1. Die neueste `Lights-x.y.z.dmg` unter [Releases](https://github.com/elehess/lights/releases/latest) laden, öffnen und **Lights** auf **Programme** ziehen.
2. Lights öffnen. macOS blockiert es beim ersten Mal: **Systemeinstellungen → Datenschutz & Sicherheit → ganz unten „Dennoch öffnen“**.
3. Falls Lights danach fragt: **Google Chrome** und die **Apple-Befehlszeilen-Werkzeuge** installieren, dann Lights nochmal öffnen.

## 2. Dem Assistenten folgen

Beim ersten Öffnen führt Lights dich durch zwei Schritte:

1. **VirtualDJ verbinden.** VirtualDJ kurz beenden, **Einrichten** klicken, dann **VirtualDJ öffnen**. Ab jetzt verbindet es sich von selbst.
2. **Songbibliothek wählen.** Meist findet Lights deine Musik selbst. Sonst den Ordner auswählen und den Zugriff erlauben. Weitere Ordner kommen in der Bibliothek über das + neben „Ordner“ dazu.

Den Assistenten findest du später unter **Einstellungen → Einrichtung**.

**LINK AN musst du nach jedem Start von VirtualDJ einmal drücken.** Du findest es in VirtualDJ bei den Pads auf der Seite **LIGHTS SETUP**. Dann steht oben in Lights „VirtualDJ · 2 Decks“, und Lights kennt beide Decks, die Fader und die Position im Song.

### Lichteffekte auf die Pads legen

Die Seiten legt Lights in VirtualDJ selbst an, du musst nichts programmieren:

- **LIGHTS EFFEKTE** (in Lights „Effekte“): läuft, solange du das Pad hältst.
- **LIGHTS LOOKS** (in Lights „Looks“): einmal drücken, läuft bis zum nächsten Drop. Nur Strobe Farbe und Blinder musst du halten.
- **LIGHTS SETUP:** hier liegt **LINK AN**.

Auf die Tasten deines Controllers legst du sie einmal selbst:

1. Am Controller die Taste für den Pad-Modus drücken, die du opfern willst, zum Beispiel **SAMPLER**.
2. In VirtualDJ über den Pads auf den Namen der Seite klicken und **LIGHTS EFFEKTE** wählen.
3. Dasselbe mit einer anderen Taste und **LIGHTS LOOKS**.

VirtualDJ merkt sich das. Ohne Controller klickst du die Pads mit der Maus an oder nimmst in Lights die Tasten 1–4 und Q–R.

## 3. Lichter verbinden

1. Lampen einschalten und die NEEWER-App am Handy ganz schließen. Sonst hält sie die Verbindung fest.
2. In Lights oben rechts auf **Einstellungen** und das Setup wählen: Klein (1), Mittel (3) oder Groß (6).
3. Bei jeder Lampe **Verbinden** drücken und sie in der Liste auswählen. Der Name fängt mit „NW-“ oder „NEEWER“ an. Sind mehrere gleich, die Lampen nacheinander einschalten.
4. Fragt macOS nach Bluetooth für Chrome: erlauben. Später geht das unter **Systemeinstellungen → Datenschutz & Sicherheit → Bluetooth**.

**Prüfen:** Neben der Lampe steht „verbunden“ statt „Simulator“. Nach jedem Öffnen von Lights verbindest du die Lampen einmal neu.

### MAC-Adresse

Nur nötig für „Strobe im Licht“ und für Farben, die durch die Röhre wandern. Alles andere geht ohne. Lights trägt sie nach dem Verbinden selbst ein und merkt sie sich.

Bleibt das Feld leer: Lampe verbunden lassen, **⌥** halten, auf das Apple-Menü klicken, dann **Systeminformationen → Bluetooth**. Dort steht sie bei der Lampe als „Adresse“. Am Android-Handy zeigt sie auch die App „nRF Connect“, am iPhone nicht.

> Das Verbinden ist wie der Rest noch nicht mit echten Lampen getestet.

## Wenn etwas nicht geht

| Problem | Lösung |
|---|---|
| Oben steht „Demo“ oder „Frei“ | Läuft ein Song? Sonst **Einstellungen → Einrichtung** öffnen und VirtualDJ neu starten. |
| „VirtualDJ“, aber nicht „2 Decks“ | **LINK AN** drücken (Schritt 2). |
| Lampe taucht nicht in der Liste auf | NEEWER-App schließen, Lampe aus- und einschalten, näher an den Mac. |
| Song wird nicht erkannt | Den Song einmal in VirtualDJ laden, damit er analysiert wird. |

## VirtualDJ von Hand einrichten

Nur nötig, falls der Assistent nicht weiterkommt.

1. In VirtualDJ unter **Einstellungen → Optionen** nach `os2l` suchen: **os2l** auf `yes`, **os2lDirectIp** auf `127.0.0.1:8765`.
2. VirtualDJ beenden und die drei Dateien aus dem Ordner [vdj](vdj) nach `~/Library/Application Support/VirtualDJ/Pads` legen.
3. VirtualDJ wieder öffnen.

Handy als Fernbedienung und Updates: siehe [README](README.md).
