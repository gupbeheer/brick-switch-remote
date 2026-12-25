# LEGO-wissel op afstand

LEGO-wissels omzetten met een motor, bediend vanaf een iPhone of iPad. Openbaar op GitHub als `gupbeheer/brick-switch-remote`.

## Licentie en merknamen
- Code (app en scripts): MIT, zie `LICENSE`. 3D-ontwerpen in `wissel-aandrijving/`: CC BY 4.0, zie `wissel-aandrijving/LICENSE`.
- Gebruik "LEGO" niet in namen van de repo, de app of bestanden. In tekst mag het beschrijvend, met de merkvermelding uit `README.md`.

## Mappen
- `Seinhuis/`: de app die de motorkast via Bluetooth aanstuurt. Zie `Seinhuis/CLAUDE.md`.
- `wissel-aandrijving/`: het 3D-geprinte kastje met motor dat de wissel omzet. Zie `wissel-aandrijving/CLAUDE.md`.

## Samenhang
- De app stuurt een korte puls. De motor schuift daarmee de stang van de wissel naar één kant en loopt dan tegen een aanslag.
- De motor meldt zijn stand niet terug. Alleen pulsduur en kracht zijn in te stellen.
- Verandert de slag of de tandwielverhouding van de aandrijving, dan moet ook de puls in de app opnieuw worden afgesteld.
