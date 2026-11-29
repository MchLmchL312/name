# Beeld uitbreiden — model, herkomst en lokale uitvoering

Onderzocht en voorbereid op 19 oktober 2026. Geen code, beelden of modellen uit ArtistAssistApp overgenomen.

## Model

- Oorspronkelijk onderzoek: Roman Suvorov, Elizaveta Logacheva, Anton Mashikhin, Anastasia Remizova, Arsenii Ashukha, Aleksei Silvestrov, Naejin Kong, Harshith Goka, Kiwoong Park en Victor Lempitsky, **Resolution-robust Large Mask Inpainting with Fourier Convolutions**, WACV 2022: [project en code](https://github.com/advimman/lama), [paper](https://arxiv.org/abs/2109.07161).
- ONNX-export door **Carve.Photos**, [modelkaart](https://huggingface.co/Carve/LaMa-ONNX), [exportproject](https://github.com/Carve-Photos/lama). De modelkaart vermeldt Apache-2.0; de oorspronkelijke code heeft dezelfde licentie. Volledige tekst in [LICENSE-LaMa.txt](LICENSE-LaMa.txt).
- Vast bestand `lama_fp32.onnx`: **208.044.816 bytes**, revisie `c3c0c9e468934d62e79c329e35d82dd09ff8c444`, SHA-256 `1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6`. URL en maten in [manifest.json](manifest.json). De langzamere dynamo-export `lama.onnx` wordt niet gebruikt.
- Gewichtbestand ongewijzigd. Eigen invoer, geometrie, masker, samenstelling, bediening en HTTP-hulp. Een vaste werkafbeelding van 512×512, met behoud van beeldverhouding en een gecentreerd doelvlak. Masker = buiten de oorspronkelijke rechthoek. Modelinvoer RGB float32 0–1; uitvoer RGB 0–255. Transparantie voor modelinvoer op wit; oorspronkelijke alpha wordt bij samenstelling teruggezet.
- Alleen het gegenereerde modelveld wordt voor de nieuwe ruimte vergroot. Het oorspronkelijke ingeladen deel wordt daarna exact op de eigen pixelmaat teruggezet. Generatie kan een zichtbare naad, herhaling of onjuiste structuur geven. Dit is geen reconstructie van wat werkelijk buiten de foto stond, geen tekstgestuurde diffusion-route en geen garantie voor nieuwe personen, architectuur of complexe objecten.

## Keuze en hardware

LaMa met een compacte CPU-runtime is gekozen na vergelijking met een eigen exemplar-/PatchMatch-route en grotere diffusion-routes. [PatchMatch](https://gfx.cs.princeton.edu/pubs/Barnes_2009_PAR/patchmatch.pdf) is bruikbaar voor texturen, maar vormt geen vervanging voor een generatief aanvulmodel. [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) ondersteunt CPU/quantisatie; zo'n tekstgestuurde route voegt hier grotere modelbestanden, geheugen- en rekentijdvragen toe en is niet meegeleverd. Er wordt niet stil overgeschakeld op een externe dienst.

Deze laptop: Ryzen 5 7535HS, 6 kernen, geïntegreerde Radeon 660M, circa **13,69 GiB fysiek RAM**. Bij de controle circa **1,98 GiB vrij**. Er is geen afzonderlijke GPU- of CUDA-eis. De CPU-route gebruikt twee reken-threads. Gemeten in een apart proces bij 512×512: model laden circa **20,7 s**, inferentie circa **5,36 s**, piekwerkset circa **579 MiB**, piek privaat gecommitteerd geheugen circa **944 MiB**. Een complete browserproef met Vermeer duurde circa **29,7 s**, met reagerende bediening. Metingen op deze machine, geen algemene snelheidsgarantie.

Elk verzoek krijgt een eigen tijdelijk rekenproces. Dat sluit bij succes, annuleren, fout of de tijdgrens van drie minuten. De lichte luisterhulp houdt dus geen geladen model vast tussen bewerkingen. Bij minder dan **1536 MiB beschikbaar fysiek geheugen** start geen berekening. Dat is een startcontrole, geen garantie dat andere programma's tijdens het rekenen geen geheugen opeisen. De bestaande inkleurhulp wordt niet automatisch gestart of gestopt; stop die zelf wanneer hij niet nodig is.

## Pakketten en licenties

Eigen lokale installatie in `.runtime/python`, zonder wijziging van de globale Python-installatie. Alleen vooraf voorbereiden gebruikt internet; starten/rekenen niet. Vastgelegd in requirements.txt:

| Pakket | Versie | Licentie/vermelding in meegeleverde wheel |
|---|---|---|
| ONNX Runtime CPU, Microsoft | 1.31.0 | MIT, `onnxruntime/LICENSE` |
| NumPy | 2.3.5 | BSD-3-Clause en meegeleverde derde-partijlicenties, `numpy-2.3.5.dist-info/LICENSE.txt` |
| Pillow | 12.0.0 | HPND/Pillow en gebundelde derde partijen, `pillow-12.0.0.dist-info/licenses/` |
| FlatBuffers, Google | 25.12.19 | Apache-2.0; volledige Apache-tekst tevens meegeleverd in LICENSE-LaMa.txt |
| Packaging | 26.3 | Apache-2.0 of BSD-2-Clause; beide teksten in de wheel |
| Protobuf, Google | 7.36.2 | BSD-3-Clause en vermeldingen in de wheel |

Uitgepakt tijdens voorbereiding circa **315 MiB**, inclusief model en CPU-pakketten. Model/runtime buiten Git. Een verse checkout heeft de voorbereidingsroute nodig. Geen betaald model, account, cloudverwerking of automatische download tijdens gebruik.

## Lokale verbinding

Nieuwe optionele hulp op **127.0.0.1:8768**, met vaste app-/modelidentiteit en een willekeurig sessietoken. Start controleert eerst of een bestaande dienst de juiste identiteit heeft. 8765, 8766 en de inkleurhulp op 8767 blijven ongemoeid. Alleen lokale `file://`-pagina's (`Origin: null`) en verzoeken zonder Origin worden geaccepteerd; andere web-originnen worden geweigerd. Gezondheid/status bevat het token; POST vereist dat token. De hulp luistert niet op het netwerk.

Aanvulverzoek: precies 512×512 RGBA-bytes en vier werkcoördinaten, zonder fotonaam of oorspronkelijk pad. Foto-/verzoekinhoud wordt niet gelogd of op schijf opgeslagen. Het rekenproces gebruikt alleen geheugen en standaardinvoer/-uitvoer. Antwoord bevat PNG, modelidentiteit, invoerhash en PNG-hash. Browser controleert de hashes en maten voordat het voorstel het huidige resultaat vervangt. Portabele bestanden bevatten de eigen bron en het kleine modelveld; opnieuw openen hoeft de hulp niet te starten.
