# Seinhuis

iPhone- en iPad-app (SwiftUI, iOS 16+, Xcode 16+) om LEGO-wissels om te zetten met een motorkast via Bluetooth. Openbaar, onder de MIT-licentie (`../LICENSE`). Alle teksten in de app zijn Nederlands.

## Doel
- Een motor draait heel even (een puls) om een wissel om te zetten en stopt vanzelf. Geen heen-en-weer.
- Vervangt voor dit doel de app "Power Box" (App Store id1613357195).
- De aandrijving wordt 3D-geprint, met een Mould King-motor.

## Status (25 december 2026)
- Compileert zonder fouten met Xcode 27.3 voor de iOS-simulator.
- De berichtopbouw (`KastProtocol.bericht`) is nagerekend: stopbericht, richtingbit, controlegetal en begrenzing op 100% kloppen.
- In de demostand getest op de iPhone 17 Pro-simulator: wissels omzetten, instellingen, extra uitgang, testknoppen en STOP werken. De iPad-weergave is nog niet bekeken.
- Nog niet met een echte kast getest: verbinding, pulsen en stopbericht via Bluetooth zijn onbekend.

- Aangepast: de puls telt pas vanaf het versturen van het startbericht, standaardpuls 100 ms, draaitijd instelbaar per 10 ms, timers lopen door tijdens scrollen.
- De slag van de aandrijving is ongeveer 83 graden (ruwweg 60 ms op 60% onbelast). Daarna staat de motor stil tegen de aanslag, dus houd pulsen kort.

## Eerste stappen
1. Compileren (lukt al; na wijzigingen opnieuw controleren):
   `xcodebuild -project Seinhuis.xcodeproj -scheme Seinhuis -destination 'generic/platform=iOS Simulator' build`
2. De gebruiker kiest zelf zijn team bij Signing & Capabilities en installeert op de iPhone. De simulator heeft geen Bluetooth; gebruik daar de demostand.
3. Test met de kast. Nog onbekend: welke kast het is en of die met de Power Box-app werkt.

## Opbouw
- `KastProtocol.swift`: opbouw van het bericht
- `Motorkast.swift`: verbinding, pulsen, stop
- `Wissel.swift`: instellingen per uitgang
- `Thema.swift`: kleuren en knopteksten
- `HoofdScherm.swift`, `InstellingenScherm.swift`: schermen (op de iPad staan de wissels in een raster, met grotere tekeningen en knoppen)

## Protocol
Bron: https://github.com/julienrat/Powerbox_Block (`docs/protocole.md`)
- Apparaatnaam `powerbox`; schrijven naar `0000ffa1-0002-1000-8000-00805f9b34fb` (let op `0002`).
- 16 bytes: `FC 0F 01 A B C D`, 8 nullen, controlegetal (som van de eerste 15 bytes, modulo 256).
- Per uitgang: bit 7 = richting, bits 0-6 = snelheid 0-127.
- Alles stoppen: `FC0F010000000000000000000000000C`
- De kast accepteert maar één verbinding tegelijk.
- Kasten die alleen via Bluetooth-advertenties werken (zoals van Mould King) worden niet ondersteund.
