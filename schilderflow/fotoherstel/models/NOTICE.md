# FSRCNN-small — herkomst en licentie

De getrainde modelgewichten zijn afkomstig uit **Saafke/FSRCNN_Tensorflow**, onder Apache License 2.0. De volledige oorspronkelijke licentie is opgenomen in `LICENSE-FSRCNN.txt`.

- Oorspronkelijk project: https://github.com/Saafke/FSRCNN_Tensorflow
- Vastgelegde revisie: `6a4812c4ef1c4f5947d79beafa32a05a6eb4a94d`.
- Modelbestanden: `FSRCNN-small_x2.pb` (9.595 bytes) en `FSRCNN-small_x4.pb` (11.131 bytes).
- SHA-256, oorspronkelijke downloadadressen en bestandsmaten: `manifest.json`.
- Model: FSRCNN-small met vijf convolutielagen, PReLU en subpixelherschikking. Dit is de subpixelvariant uit het genoemde project, gebaseerd op FSRCNN van Dong, Loy en Tang (ECCV 2016).

Aanpassing voor Schilder Flow: uitsluitend de vaste filtergewichten, bias en PReLU-parameters zijn uit de TensorFlow-bestanden gelezen en zonder hertraining naar een ingebed JSON-blok in `index.html` overgezet. Gewichten zijn voor de eigen JavaScript-uitvoering herschikt van HWIO naar O–H–W–I en blijven dezelfde float32-waarden. `embedded-models.json` bevat dezelfde afgeleide modelgegevens. Deze omzetting en de eigen JavaScript-inferentie zijn werk van Schilder Flow; de TensorFlow- of OpenCV-runtime wordt niet meegeleverd.

De eigen toepassing gebruikt randreplicatie rond tegels, gewone interpolatie voor kleur en transparantie, en modelvoorspelling voor de fotografische Y-component in volledig dekkende gebieden. Transparante randen krijgen gewone interpolatie. Dit zijn expliciete verschillen in de beeldvoor-/nabewerking ten opzichte van het oorspronkelijke TensorFlow-voorbeeld; de getrainde gewichten zijn ongewijzigd. Een schatting van detail bewijst geen oorspronkelijke beeldinhoud.

De browser gebruikt het ingebedde modelblok: tijdens gebruik worden geen modellen, scripts of foto’s via internet opgehaald. Bewaar deze licentiebestanden bij verspreiding van de app. `tools/prepare-models.py` en `tools/validate-models.py` zijn alleen ontwikkelhulpmiddelen; de gewone app heeft geen Python of buildstap nodig.
