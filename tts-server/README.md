---
title: Michael TTS
sdk: docker
app_port: 7860
---

# שרת הקראה בקול Michael

שרת קטן שמקבל טקסט בעברית ומחזיר קובץ WAV בקול Michael.
המערכת ב-Vercel (`api/index.js`) פונה אליו בכל הקראה. אם הוא לא זמין,
המערכת עוברת אוטומטית ל-TTS של ימות המשיח.

השרת רץ בנפרד מ-Vercel כי המודלים גדולים מדי לפונקציה של Vercel
(כ-370MB בדיסק וכ-1.6GB זיכרון בזמן ריצה).

> רישיון המודלים: CC non-commercial – לשימוש לא מסחרי בלבד.

## הקמה בחינם ב-Hugging Face Spaces

1. נכנסים ל-https://huggingface.co/new-space
2. בוחרים שם (למשל `michael-tts`), ב-SDK בוחרים **Docker** ובתבנית **Blank**, ובחומרה **CPU basic (free)**.
3. מעלים ל-Space את כל הקבצים שבתיקייה הזו: `Dockerfile`, `README.md`, `requirements.txt`, `server.py`, `download_models.py`.
4. ב-Settings של ה-Space, תחת **Variables and secrets**, מוסיפים Secret בשם `TTS_API_KEY` עם סיסמה ארוכה כלשהי.
5. מחכים שהבנייה תסתיים (כמה דקות). כתובת השרת תהיה בצורה `https://USERNAME-michael-tts.hf.space`.
6. בודקים בדפדפן: `https://USERNAME-michael-tts.hf.space/health` צריך להחזיר `{"status": "ok"}`.

שימו לב: Space חינמי "נרדם" אחרי 48 שעות בלי שימוש. הבקשה הראשונה אחרי שינה
לוקחת זמן, ובינתיים המערכת תקריא ב-TTS של ימות.

## חיבור ל-Vercel

בהגדרות הפרויקט ב-Vercel, תחת **Settings → Environment Variables**, מוסיפים:

| שם | ערך |
|---|---|
| `TTS_SERVER_URL` | כתובת השרת, למשל `https://USERNAME-michael-tts.hf.space` |
| `TTS_API_KEY` | אותה סיסמה שהוגדרה ב-Space |

אחרי ההוספה צריך לעשות Redeploy לפרויקט ב-Vercel.

## הרצה על שרת משלכם (VPS)

```bash
docker build -t michael-tts .
docker run -d -p 7860:7860 -e TTS_API_KEY=סיסמה --restart unless-stopped michael-tts
```

צריך לפחות 2GB זיכרון.

## הגדרות אופציונליות (משתני סביבה)

| שם | ברירת מחדל | הסבר |
|---|---|---|
| `TTS_LENGTH_SCALE` | `1.0` | מהירות: מספר קטן יותר = מהיר יותר (למשל `0.85`) |
| `TTS_MAX_CHARS` | `5000` | אורך טקסט מקסימלי לבקשה |
| `PORT` | `7860` | פורט השרת |

## ממשק

- `POST /tts` עם JSON `{"text": "..."}` וכותרת `X-Api-Key` → מחזיר `audio/wav`
- `GET /health` → `{"status": "ok"}`
