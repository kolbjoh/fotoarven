# Fotoarven

Gratis norske verktøy for gamle bilder. Fargelegging, negativ, forbedring og bildekart kjører i nettleseren, og de bildene lastes ikke opp.

Valgfri restaurering – riper, ansikt, oppskalering og farge – er en betalt tjeneste ved siden av. Du betaler per bilde eller ett beløp i året. Det finnes ingen ukentlig trekk. Fornyelse er av til du selv skrur den på, og filene tilhører familien.

Eid av Kolbjørn Halle. Prisene og personvernteksten i denne versjonen er utkast og skal godkjennes før lansering.

Resultatet snus etter EXIF, så det vises rett vei. Originalfilen lagres urørt.

## Kom i gang

```bash
python3 -m pip install -r server/requirements.txt
python3 scripts/fetch_deoldify.py   # valgfritt, ca. 64 MB, gitignorert
npm test
npm start
```

`node scripts/capture_screenshots.mjs` tar skjermbilder. Det krever `playwright-core` og Chrome, og er ikke en del av testene.

Tjenesten lytter på `http://127.0.0.1:4173`. Betaling er låst til test/mock.

## Hva som kjører, og hva som er en stub

| Del | Status |
| --- | --- |
| Gratisverktøyene i `index.html` | Uendret i funksjon. De kjører fortsatt lokalt. |
| Riper og flak | Ekte, klassisk OpenCV-inpainting. Ikke en generativ modell. Store flak kan bli glatte. |
| Ansikt | Ekte Haar-kaskade fra OpenCV og lokal skarphet. GFPGAN og CodeFormer er ikke med. |
| Oppskalering | Ekte Lanczos, inntil 2×. Real-ESRGAN er ikke med. |
| Fargelegging | Ekte DeOldify (MIT) når `models/deoldify.quant.onnx` finnes. Filen følger ikke med kildekoden. Uten den hoppes steget ærlig over. |
| Åpen backend | Ekte plugg: sett `FOTOARVEN_REALESRGAN_BIN`, `FOTOARVEN_FACE_BIN` (`FOTOARVEN_FACE_MODEL=gfpgan` eller `codeformer`), `FOTOARVEN_SCRATCH_BIN` eller `FOTOARVEN_COLOR_BIN` til et lokalt program. Det får to argumenter, innfil og utfil. Ingen shell, ingen nedlasting. |
| Mock-backend | Bare tester. Lager et lite PNG. Skjult i grensesnittet. |
| Vipps og Stripe | Abstraksjon med to test-klasser. De kontakter ikke Vipps eller Stripe. `sk_live_` og Vipps produksjon avvises. Ingen kortnummer. |
| Familiealbum | Lokale filer under `data/` (gitignorert), eller `FOTOARVEN_DATA_DIR`. Original og resultat kan lastes ned enkeltvis eller som zip, og slettes. Bildetekst («hvem er på bildet») følger bildet. Ingen brukerkonto. Lenken er tilgangen. |
| Kreditter | Pakker går ikke ut på dato. Familieår-kreditter faller bort når perioden er slutt, og brukes først. En feilet kjøring legger kreditten tilbake i samme pott. Fornyelse er av til du skrur den på. |
| Personvern | Utkast, merket for gjennomgang. Ikke juridisk råd. |

## Priser (forslag)

- Liten pakke: 49 kr for 5 bilder
- Familiepakke: 129 kr for 15 bilder
- Slektspakke: 249 kr for 40 bilder
- Familieår: 349 kr for 120 bilder i tolv måneder. Ubrukte faller bort når perioden er slutt.

Et ukentlig trekk på 9,99 USD blir omtrent 5 455 kr i året med kursanslaget 10,50 (desember 2026). Det er en illustrasjon av prisformen, ikke omtale av ett produkt.

## Eksempelbilder

Se `samples/ATTRIBUTION.md`. Begge er offentlig eiendom.
