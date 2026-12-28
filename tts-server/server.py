"""
שרת הקראה (TTS) בקול Michael
=============================
שרת קטן ועצמאי שמקבל טקסט בעברית ומחזיר קובץ WAV מוקרא בקול Michael
(מודל Piper עברי של Phonikud). השרת רץ בנפרד מ-Vercel, כי המודלים גדולים
מדי לפונקציה של Vercel (כ-370MB, וכ-1.6GB זיכרון בזמן ריצה).

ממשק:
  POST /tts   גוף: JSON {"text": "..."}   תשובה: audio/wav (PCM 16-bit)
  GET  /health                           תשובה: {"status": "ok"}

אבטחה (אופציונלי): אם מוגדר משתנה הסביבה TTS_API_KEY, כל בקשה ל-/tts
חייבת לכלול כותרת X-Api-Key עם אותו ערך.

רישיון המודלים: CC non-commercial - לשימוש לא מסחרי בלבד.
"""

import io
import json
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import soundfile as sf
from phonikud import phonemize
from phonikud_onnx import Phonikud
from piper_onnx import Piper

MODELS_DIR = os.environ.get('MODELS_DIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models'))
PORT = int(os.environ.get('PORT', '7860'))
API_KEY = os.environ.get('TTS_API_KEY', '')

# מהירות ההקראה: 1.0 = הקצב הרגיל של הקול (כמו בדוגמה michael_normal)
LENGTH_SCALE = float(os.environ.get('TTS_LENGTH_SCALE', '1.0'))

# אורך מקסימלי לטקסט בבקשה אחת (הגנה מפני עומס)
MAX_TEXT_CHARS = int(os.environ.get('TTS_MAX_CHARS', '5000'))

# הפסקה קצרה בין משפטים (שניות)
SENTENCE_PAUSE_SEC = 0.25

print('Loading models...', flush=True)
NIKUD = Phonikud(os.path.join(MODELS_DIR, 'phonikud-1.0.int8.onnx'))
VOICE = Piper(os.path.join(MODELS_DIR, 'michael.onnx'), os.path.join(MODELS_DIR, 'model.config.json'))
print('Models loaded.', flush=True)

# מנוע ה-ONNX לא מיועד לריצה מקבילה על אותו מודל - מעבדים בקשה אחת בכל פעם
SYNTH_LOCK = threading.Lock()


def split_sentences(text: str):
    """מפצל טקסט ארוך למשפטים, כדי שכל קטע יעובד בנפרד."""
    parts = re.split(r'(?<=[.!?\n])\s+', text.strip())
    return [p.strip() for p in parts if p.strip()]


def synthesize(text: str) -> bytes:
    """מקריא טקסט בקול Michael ומחזיר בייטים של קובץ WAV."""
    chunks = []
    sample_rate = 22050
    with SYNTH_LOCK:
        for sentence in split_sentences(text):
            phonemes = phonemize(NIKUD.add_diacritics(sentence))
            samples, sample_rate = VOICE.create(phonemes, is_phonemes=True, length_scale=LENGTH_SCALE)
            chunks.append(samples)
            chunks.append(np.zeros(int(sample_rate * SENTENCE_PAUSE_SEC), dtype=np.float32))

    if not chunks:
        raise ValueError('empty text')

    audio = np.concatenate(chunks)
    out = io.BytesIO()
    sf.write(out, audio, sample_rate, format='WAV', subtype='PCM_16')
    return out.getvalue()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.rstrip('/') in ('', '/health'):
            self._send_json(200, {'status': 'ok'})
        else:
            self._send_json(404, {'error': 'not found'})

    def do_POST(self):
        if self.path.rstrip('/') != '/tts':
            self._send_json(404, {'error': 'not found'})
            return

        if API_KEY and self.headers.get('X-Api-Key', '') != API_KEY:
            self._send_json(401, {'error': 'unauthorized'})
            return

        try:
            length = int(self.headers.get('Content-Length', 0))
            payload = json.loads(self.rfile.read(length).decode('utf-8') or '{}')
            text = str(payload.get('text', '')).strip()

            if not text:
                self._send_json(400, {'error': 'missing text'})
                return
            if len(text) > MAX_TEXT_CHARS:
                self._send_json(413, {'error': f'text longer than {MAX_TEXT_CHARS} characters'})
                return

            wav = synthesize(text)
            self.send_response(200)
            self.send_header('Content-Type', 'audio/wav')
            self.send_header('Content-Length', str(len(wav)))
            self.end_headers()
            self.wfile.write(wav)

        except Exception as exc:  # noqa: BLE001 - כל שגיאה מוחזרת כ-JSON
            self._send_json(500, {'error': str(exc)})

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print('[tts-server] ' + (fmt % args), flush=True)


if __name__ == '__main__':
    print(f'Listening on port {PORT}', flush=True)
    ThreadingHTTPServer(('0.0.0.0', PORT), Handler).serve_forever()
