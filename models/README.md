# Modellfiler

Vektene følger ikke med kildekoden. Fotoarven laster dem ikke ned av seg selv.

Fargelegging i den klassiske pipelinen bruker DeOldify (MIT) når denne filen finnes:

`models/deoldify.quant.onnx`

Samme fil som gratisverktøyet kan hente. Last den ned med:

```bash
python3 scripts/fetch_deoldify.py
```

Real-ESRGAN, GFPGAN og CodeFormer kobles til som lokale program. Se README i rotmappen. Ingen av disse pakkene er med i repositoriet.
