# Wissel-aandrijving

3D-geprint kastje dat naast een LEGO-wissel op de baan klikt. Een Mould King M-motor draait een tandwiel, dat een gele schuif verplaatst. De schuif duwt de eigen stang van de wissel om. De wissel zelf wordt niet aangepast: alleen de gele hendel gaat eraf. Openbaar, onder CC BY 4.0 (`LICENSE`).

## Ontwerp
- Bron: https://claude.ai/artifact/Qw5HCWyqgULzcU228AYKFE (privé, 3D Builds op claude.ai). Deze map is daaruit overgenomen op 25 december 2026.
- Ingesteld op **linkse wissel** (`side = 1` in `bron/main.asm.txt`). Rechts is het spiegelbeeld; de rechtse bestanden zijn apart geëxporteerd.

## Status (25 december 2026)
- Basis en schuif zijn geprint (links). De basis past op de baan en de motor past erin. Met de hand op het deksel zet de motor de wissel om.
- Het derde deksel (star, met haken) staat in deze map. Of het houdt, is nog niet bekend.

## Mappen
- `bron/`: tekstbestanden van het ontwerp in de CAD-taal Partdown. `main.asm.txt` is het begin, `*.part.txt` zijn de onderdelen, `*.test.txt` de sterkteberekeningen, `*.tab.txt` de tabbladen Try it en Build it.
- `printbestanden/links` en `/rechts`: per onderdeel een 3MF en een STL, en alles samen in `wissel-aandrijving-*.3mf`.
- `step/links` en `/rechts`: dezelfde onderdelen als STEP, plus `samenstelling-*.step` met motor en baan erbij.
- `gereedschap/`: `cad` start het lokale 3D Builds-programma, `exporteer.sh` maakt alle bestanden opnieuw.
- `.3d-builds/`: dat programma zelf, niet in git.
- Weggelaten uit `bron/`: `*.mesh.txt` en `*.stress.txt` (berekende uitvoer).

## Aanpassen en opnieuw exporteren
Via claude.ai:
1. Open het ontwerp en wijzig een maat bij Parts, of vraag Claude daar om de wijziging.
2. Controleer dat "Track switch" goed staat: 0 is rechts, 1 is links.
3. Download de printbestanden bij Build it > Parts en zet ze in `printbestanden/`.
4. Werk `bron/`, `step/` en dit bestand bij, zodat alles bij dezelfde versie hoort.

In Claude Code:
1. Pas de tekst in `bron/` aan. De taal staat beschreven in `.3d-builds/artifact-type/v3/kernel/partdown.md`.
2. Controleer het model: kopieer `bron/` naar een tijdelijke map en draai `gereedschap/cad MAP --picture beeld.png`. Los nieuwe regels met `ERROR` op. Hulp: `gereedschap/cad --help options`.
3. Draai `gereedschap/exporteer.sh`. Dat maakt alle 3MF-, STL- en STEP-bestanden opnieuw, links en rechts, in ongeveer een halve minuut. Met een doelmap erachter schrijft het daarheen, handig om eerst te vergelijken.
4. Werk dit bestand bij en check alles samen in.

- Na een wijziging hier loopt het ontwerp op claude.ai achter. Vraag Claude daar om `bron/` over te nemen, of maak wijzigingen maar op één plek.
- Bekende melding: `no_collisions()` meldt de basis tegen de plaat en de baan. Dat zijn de ribbels die op de noppen klemmen.
- De sterkteberekeningen horen bij de huidige maten. Na een wijziging aan deksel of schuif moeten ze opnieuw: `gereedschap/cad --help tests`.
- Pas een STL of 3MF niet met de hand aan: de bron loopt dan uit de pas.

### Het programma in `.3d-builds/`
- Dit is het 3D Builds-programma van Anthropic (ongeveer 33 MB). Het staat in `.gitignore`: er is geen duidelijke toestemming gevonden om het te verspreiden, en `bron/` en de exports zijn zonder te gebruiken.
- `gereedschap/cad` controleert bij elke start alle bestanden tegen `gereedschap/3d-builds.sha256`. Nodig: Node 22 of nieuwer.
- Na een nieuwe clone ontbreekt de map. Kopieer hem van een andere computer, of vraag Claude in de chat bij het ontwerp om hem opnieuw te plaatsen. Een nieuwere versie vraagt ook om een nieuw `3d-builds.sha256`.
- De licenties van gebruikte onderdelen staan in de `THIRD_PARTY_NOTICES.txt`-bestanden daar.

## Onderdelen en printinstellingen
Bambu Lab P2S met AMS 2 Pro, PETG, laaghoogte 0,2 mm, zonder support. De 3MF bevat wanden, vulling en ligging; een STL alleen vorm en ligging.

| Onderdeel | Wanden | Vulling | PETG | Maat op het bed (mm) |
|---|---|---|---|---|
| Base (basis) | 3 | 25% | ca. 23 g | 80 x 32 x 31 |
| Lid (deksel) | 3 | 25% | ca. 12 g | 78,8 x 40,3 x 33,8 |
| Slider (schuif, geel) | 4 | 60% | ca. 3 g | 33,8 x 20,8 x 14,4 |

- In Bambu Studio staan wanden en vulling onder Objecten > Lagen > Bereik. Lege velden bij het onderdeel zelf zijn normaal; niet invullen.
- De 3MF heeft één kleur. Voor een gele schuif: wijs filament 2 toe aan Slider en print per object, anders wisselt de printer elke laag van kleur.
- Print eerst de basis en pas die op de baan.

## Erbij nodig
- LEGO-wissel van kunststof: 53407 (links) of 53404 (rechts)
- LEGO-tandwiel met 8 tanden: 3647 of 10928
- LEGO-as van 2 noppen: 32062
- LEGO-plaat 2x4: 3020, onder het open eind van de basis
- Mould King M-motor
- Motorkast: een "powerbox"-variant, niet die van Mould King. Zie `../Seinhuis/CLAUDE.md`.

## Maten en herkomst
| Gegeven | Waarde | Herkomst |
|---|---|---|
| Slag van de schuif | 5,8 mm getekend, 6,4 mm van aanslag tot aanslag | ontwerp |
| Verplaatsing per omwenteling | 25,13 mm (8 tanden, steek 3,14 mm) | berekend |
| Draaihoek van kant naar kant | ca. 83 graden, tot 92 graden bij de aanslagen | berekend |
| Motor | 48 x 23,2 x 23,6 mm | maten van de LEGO 8883, niet nagemeten aan de Mould King |
| Baan, hendelblok en stang | zie `track.part.txt` en `rod.part.txt` | LDraw-modellen van gebruikers, niet nagemeten |
| Motor onbelast / vastgelopen | 405 tpm / 11 N·cm | gepubliceerd voor de LEGO-motor bij 9 V; voor Mould King onbekend |
| Duwkracht bij vastgelopen motor | ca. 27 N | berekend uit 11 N·cm |

De wissel klikt om: eerst is een stevige duw nodig, daarna springt hij zelf naar de andere kant. Die kracht is niet gemeten.

## Mislukte prints en wat ze leerden
1. **Eerste deksel, met kleine klikrandjes:** schoot los. Een korte tik was al te lang; aan het eind klom het tandwiel in de tanden en duwde het de schuif en het deksel omhoog.
2. **Tweede deksel, met verende strip (ca. 2 N):** bleef vastzitten, maar de schuif ratelde over het tandwiel voordat de wissel omklikte. De duw boven en de weerstand onder kantelen de schuif omhoog. **Maak de aandruk dus niet opnieuw verend zonder de omklikkracht te meten.**
3. **Derde deksel, star met twee haken onder de basis (huidig):** ligt 0,15 mm boven de schuif. De motor loopt nu vast tegen de aanslag; pulsen moeten daarom kort zijn.

De inkepingen voor de oude klikrandjes zitten nog in de basis. Ze hebben geen functie meer.

## Berekend, niet beproefd
- Blad van de schuif (`test_blade`): 1,85 keer de 27 N duwkracht, eis 1,5.
- Deksel (`test_lid`): 2,16 keer een geschatte 35 N omhoog, eis 1,5. Een slechte print kan al rond 25 N breken.
- Vermoeiing, warmte en slijtage zitten niet in deze berekeningen.

## Nog te testen
- Houden de haken van het derde deksel, en is het goed open te maken (richels naar buiten trekken)?
- Blijft de basis op de baan zitten, of hield de hand die ook tegen?
- Hoe warm wordt de motor na veel omzettingen?
- Kan een trein vanaf de verkeerde kant door de wissel? Die moet dan de motor terugduwen.
- De rechtse versie is nooit geprint.

## Puls in Seinhuis
- Bij 60% kracht duurt de slag onbelast rekenkundig ongeveer 60 ms.
- Begin met 100 ms en 60%. Klikt de wissel niet om, verhoog dan eerst de kracht in stappen van 10% en daarna de tijd in stappen van 20 ms.
- De rest van de puls staat de motor stil onder stroom en wordt hij warm.
