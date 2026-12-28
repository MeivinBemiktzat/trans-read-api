"""מוריד את קבצי המודלים של קול Michael (מתבצע פעם אחת, בזמן בניית השרת)."""
import os
import urllib.request

BASE = 'https://huggingface.co'
FILES = {
    'michael.onnx': f'{BASE}/Phonikud/phonikud-tts-checkpoints/resolve/main/michael.onnx',
    'model.config.json': f'{BASE}/Phonikud/phonikud-tts-checkpoints/resolve/main/model.config.json',
    'phonikud-1.0.int8.onnx': f'{BASE}/Phonikud/phonikud-onnx/resolve/main/phonikud-1.0.int8.onnx',
}

models_dir = os.environ.get('MODELS_DIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models'))
os.makedirs(models_dir, exist_ok=True)

for name, url in FILES.items():
    path = os.path.join(models_dir, name)
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        print(f'{name}: already exists')
        continue
    print(f'Downloading {name} ...', flush=True)
    urllib.request.urlretrieve(url, path)
    print(f'{name}: {os.path.getsize(path) // (1024 * 1024)} MB')
