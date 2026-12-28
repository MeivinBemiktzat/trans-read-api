"""
תמלול קול לטקסט
================
פונקציית Vercel Python נפרדת מהמערכת הראשית (Node.js), אחראית אך ורק על
תמלול קובץ הקלטה (wav) לטקסט. הקוד ב-api/index.js (Node.js) מוריד את
ההקלטה מימות ושולח את בייטי ה-wav הגולמיים ל-endpoint הזה (/api/transcribe)
בבקשת POST, ומקבל בחזרה JSON בצורה {"text": "..."}.

שיטת התמלול: ספריית SpeechRecognition (PyPI), עם recognize_google() -
זו שיטת Google Web Speech API עם מפתח ברירת מחדל המוטמע בספרייה עצמה,
ולכן אינה דורשת הנפקת API key או חשבון Google Cloud. חשוב לדעת: זהו
שימוש לא-רשמי במפתח פנימי, ולכן אין ערבות רשמית לזמינות/יציבות ארוכת-טווח
מצד גוגל - מתאים לפרויקט בהיקף כזה, אך לא לשירות production בקנה מידה גדול.

ריפוד השקט: לפני שליחת האודיו לתמלול, מוסיפים חצי שנייה של שקט בתחילת
ובסוף ההקלטה - כדי שהתמלול לא "יבלע" חצאי מילים בקצוות ההקלטה.
"""

import io
import json
import os
import shutil
import stat

import speech_recognition as sr
from pydub import AudioSegment

# שפת התמלול - עברית. ניתן לשנות ל-'en-US' וכו' אם יידרש בעתיד.
TRANSCRIBE_LANGUAGE = 'he-IL'

# משך ריפוד השקט לפני/אחרי ההקלטה (מילישניות)
SILENCE_PADDING_MS = 500


def _ensure_flac_on_path():
    """
    הספרייה ממירה את האודיו ל-FLAC בעזרת קובץ הרצה שמגיע איתה.
    ב-Vercel מערכת הקבצים לקריאה בלבד (חוץ מ-/tmp), ולכן ייתכן שאי אפשר
    לסמן את הקובץ כבר-הרצה במקומו. מעתיקים אותו ל-/tmp ומוסיפים ל-PATH.
    """
    if shutil.which('flac'):
        return
    src = os.path.join(os.path.dirname(sr.__file__), 'flac-linux-x86_64')
    if not os.path.exists(src):
        return
    dst_dir = '/tmp/flac-bin'
    dst = os.path.join(dst_dir, 'flac')
    try:
        if not os.path.exists(dst):
            os.makedirs(dst_dir, exist_ok=True)
            shutil.copyfile(src, dst)
            os.chmod(dst, os.stat(dst).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        os.environ['PATH'] = dst_dir + os.pathsep + os.environ.get('PATH', '')
    except OSError:
        # אם ההעתקה נכשלה - הספרייה תנסה בעצמה להשתמש בקובץ המקורי
        pass


def pad_with_silence(wav_bytes: bytes) -> bytes:
    """מוסיף שקט לפני ואחרי קובץ wav, ומחזיר בייטים של wav חדש."""
    audio = AudioSegment.from_wav(io.BytesIO(wav_bytes))
    silence = AudioSegment.silent(duration=SILENCE_PADDING_MS, frame_rate=audio.frame_rate)
    padded = silence + audio + silence
    out = io.BytesIO()
    padded.export(out, format='wav')
    return out.getvalue()


def transcribe_wav_bytes(wav_bytes: bytes) -> str:
    """מתמלל בייטי wav לטקסט. מחזיר מחרוזת ריקה אם לא זוהה דיבור."""
    _ensure_flac_on_path()

    try:
        audio_bytes = pad_with_silence(wav_bytes)
    except Exception:  # noqa: BLE001 - אם הריפוד נכשל, מתמללים את ההקלטה כמו שהיא
        audio_bytes = wav_bytes

    recognizer = sr.Recognizer()
    with sr.AudioFile(io.BytesIO(audio_bytes)) as source:
        audio_data = recognizer.record(source)

    try:
        return recognizer.recognize_google(audio_data, language=TRANSCRIBE_LANGUAGE)
    except sr.UnknownValueError:
        # לא זוהה דיבור בהקלטה - לא שגיאה, פשוט אין תוצאה
        return ''
    except sr.RequestError as exc:
        raise RuntimeError(f'שירות התמלול של גוגל לא זמין כרגע: {exc}') from exc


# --- Vercel Python serverless handler (BaseHTTPRequestHandler convention) ---
from http.server import BaseHTTPRequestHandler


class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            wav_bytes = self.rfile.read(content_length)

            if not wav_bytes:
                self._send_json(400, {'error': 'לא התקבל קובץ אודיו'})
                return

            text = transcribe_wav_bytes(wav_bytes)
            self._send_json(200, {'text': text})

        except Exception as exc:  # noqa: BLE001 - צריך להחזיר כל שגיאה כ-JSON ל-Node.js
            self._send_json(500, {'error': str(exc)})

    def do_GET(self):
        # בדיקת תקינות פשוטה מהדפדפן
        self._send_json(200, {'status': 'ok'})

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
