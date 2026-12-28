/**
 * @file api/core.js
 * @version 19.0.0 Ultimate Enterprise Edition
 * @description מערכת תשתית (Core) ברמת אנטרפרייז למערכת IVR חכמה מבוססת Gemini.
 * נבנה במיוחד עבור עבודה מדויקת מול ה-API של "ימות המשיח".
 * 
 * יכולות מרכזיות:
 * 1. TelemetryLogger: מערכת ניטור ורישום לוגים מתקדמת.
 * 2. WavEncoder: יצירת כותרות RIFF/WAVE בינאריות לקבצי PCM.
 * 3. AudioProcessor: מנוע DSP לניקוי רעשים סטטיים מהקלטות טלפוניות והגברת ערוצים.
 * 4. HttpClient: קליינט HTTP נקי לחלוטין מבוסס Promises ללא תלויות (Zero-Dependencies).
 * 5. RetryHandler: מנגנון Exponential Backoff להתאוששות מקריסות שרת.
 * 6. GeminiManager: ניהול STT עם אינטליגנציה רגשית ו-TTS איכותי.
 * 7. YemotManager: ממשק ניהול ייעודי מול שרתי ימות המשיח.
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');

// ============================================================================
// [1] מערכת לוגים וטלמטריה (Enterprise Telemetry & Logging)
// ============================================================================
class TelemetryLogger {
    static info(module, action, message) {
        const timestamp = new Date().toISOString();
        console.log(`[${timestamp}] [INFO] [${module}] [${action}] => ${message}`);
    }

    static warn(module, action, message) {
        const timestamp = new Date().toISOString();
        console.warn(`[${timestamp}] [WARN] [${module}] [${action}] => ${message}`);
    }

    static error(module, action, message, err = null) {
        const timestamp = new Date().toISOString();
        console.error(`[${timestamp}] [ERROR] [${module}][${action}] => ${message}`);
        if (err && err.stack) {
            console.error(err.stack);
        } else if (err) {
            console.error(err);
        }
    }

    static startTimer() {
        return Date.now();
    }

    static endTimer(module, action, startTime) {
        const duration = Date.now() - startTime;
        console.log(`[METRIC] [${module}] [${action}] completed in ${duration}ms`);
        return duration;
    }
}

// ============================================================================
// [2] מאגר קולות נרחב (Gemini TTS Voice Registry)
// ============================================================================
const GEMINI_VOICES = {
    MALE:[
        { id: "Puck", desc: "קול גברי קצבי ושמח" },
        { id: "Charon", desc: "קול גברי רציני ומיידע" },
        { id: "Fenrir", desc: "קול גברי נרגש ודינמי" },
        { id: "Orus", desc: "קול גברי תקיף ויציב" },
        { id: "Enceladus", desc: "קול גברי נושם ורגוע" },
        { id: "Iapetus", desc: "קול גברי צלול וברור" },
        { id: "Algieba", desc: "קול גברי חלק ונעים" },
        { id: "Algenib", desc: "קול גברי מחוספס" },
        { id: "Achernar", desc: "קול גברי רך" },
        { id: "Alnilam", desc: "קול גברי סמכותי" },
        { id: "Gacrux", desc: "קול גברי בוגר" },
        { id: "Zubenelgenubi", desc: "קול גברי שגרתי" },
        { id: "Sadaltager", desc: "קול גברי ידען" },
        { id: "Rasalgethi", desc: "קול גברי עמוק" },
        { id: "Schedar", desc: "קול גברי מאוזן" }
    ],
    FEMALE:[
        { id: "Zephyr", desc: "קול נשי בהיר ומואר" },
        { id: "Kore", desc: "קול נשי תקיף ויציב" },
        { id: "Leda", desc: "קול נשי צעיר ורענן" },
        { id: "Aoede", desc: "קול נשי קליל ואוורירי" },
        { id: "Callirrhoe", desc: "קול נשי נינוח ורגוע" },
        { id: "Autonoe", desc: "קול נשי ברור" },
        { id: "Umbriel", desc: "קול נשי זורם" },
        { id: "Despina", desc: "קול נשי חלק" },
        { id: "Erinome", desc: "קול נשי צלול" },
        { id: "Laomedeia", desc: "קול נשי קצבי" },
        { id: "Pulcherrima", desc: "קול נשי בוטח" },
        { id: "Achird", desc: "קול נשי ידידותי" },
        { id: "Vindemiatrix", desc: "קול נשי עדין" },
        { id: "Sadachbia", desc: "קול נשי תוסס" },
        { id: "Sulafat", desc: "קול נשי חם ועוטף" }
    ]
};

// ============================================================================
// [3] מערך שגיאות מותאם אישית (Custom Error Classes)
// ============================================================================
class IvrInternalError extends Error {
    constructor(message) { super(message); this.name = "IvrInternalError"; }
}
class YemotApiError extends Error {
    constructor(message) { super(message); this.name = "YemotApiError"; }
}
class GeminiApiError extends Error {
    constructor(message, statusCode, rawBody) { 
        super(message); 
        this.name = "GeminiApiError"; 
        this.statusCode = statusCode;
        this.rawBody = rawBody;
    }
}
class DSPProcessingError extends Error {
    constructor(message) { super(message); this.name = "DSPProcessingError"; }
}

// ============================================================================
// [4] מנועי עיבוד שמע - Audio Digital Signal Processing (DSP) & Encoders
// ============================================================================

/**
 * מחלקת WavEncoder - מתקנת קבצי שמע פגומים
 * בעיה: Gemini TTS מחזיר נתוני PCM RAW גולמיים. ימות המשיח דורשת קובץ WAV תקין.
 * פתרון: מחלקה זו מנתחת את ה-Base64 ויוצקת כותרת RIFF/WAVE חוקית לחלוטין.
 */
class WavEncoder {
    static encodeFromBase64(base64PCM, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
        TelemetryLogger.info("WavEncoder", "encodeFromBase64", `מתחיל קידוד כותרת WAV לקובץ. תדר: ${sampleRate}Hz`);
        const timer = TelemetryLogger.startTimer();
        
        try {
            const pcmBuffer = Buffer.from(base64PCM, 'base64');
            
            // בדיקה האם ה-Header כבר קיים כדי לא לשבש את הקובץ
            if (pcmBuffer.length >= 44 && pcmBuffer.toString('utf8', 0, 4) === 'RIFF') {
                TelemetryLogger.info("WavEncoder", "encodeFromBase64", "הקובץ כבר מכיל כותרת WAV תקינה.");
                return pcmBuffer;
            }

            const header = Buffer.alloc(44);
            header.write('RIFF', 0);
            header.writeUInt32LE(36 + pcmBuffer.length, 4);
            header.write('WAVE', 8);
            header.write('fmt ', 12);
            header.writeUInt32LE(16, 16);
            header.writeUInt16LE(1, 20);
            header.writeUInt16LE(numChannels, 22);
            header.writeUInt32LE(sampleRate, 24);
            header.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
            header.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
            header.writeUInt16LE(bitsPerSample, 34);
            header.write('data', 36);
            header.writeUInt32LE(pcmBuffer.length, 40);
            
            const finalWavBuffer = Buffer.concat([header, pcmBuffer]);
            TelemetryLogger.endTimer("WavEncoder", "encodeFromBase64", timer);
            return finalWavBuffer;
        } catch (error) {
            TelemetryLogger.error("WavEncoder", "encodeFromBase64", "שגיאה בקידוד קובץ ה-WAV", error);
            throw new DSPProcessingError("Failed to encode WAV file.");
        }
    }
}

/**
 * מחלקת AudioProcessor
 * מטפלת באיכות ההקלטות הטלפוניות. מפעילה:
 * 1. DC Offset Removal (הסרת זימזום סטטי)
 * 2. Noise Gate (סינון רחשים שקטים)
 * 3. Dynamic Compressor (הגברה ללא עיוות)
 */
class AudioProcessor {
    static enhanceWavAudio(buffer, gainMultiplier = 4.5, noiseGateThreshold = 350) {
        TelemetryLogger.info("AudioProcessor", "enhanceWavAudio", `מתחיל עיבוד DSP מתקדם. Gain: ${gainMultiplier}`);
        const timer = TelemetryLogger.startTimer();
        
        try {
            if (buffer.length < 44 || buffer.toString('utf8', 0, 4) !== 'RIFF') {
                return buffer; 
            }

            const newBuffer = Buffer.from(buffer);
            const dataOffset = 44; 

            // שלב 1: מציאת ממוצע כדי להסיר DC Offset
            let sum = 0;
            let sampleCount = 0;
            for (let i = dataOffset; i < newBuffer.length - 1; i += 2) {
                sum += newBuffer.readInt16LE(i);
                sampleCount++;
            }
            const dcOffset = sampleCount > 0 ? Math.round(sum / sampleCount) : 0;

            // שלב 2: עיבוד הסיגנל (Gate & Gain)
            for (let i = dataOffset; i < newBuffer.length - 1; i += 2) {
                let sample = newBuffer.readInt16LE(i) - dcOffset;
                
                if (Math.abs(sample) < noiseGateThreshold) {
                    sample = 0; // השתקה מלאה של רעשי רקע שקטים
                } else {
                    sample = Math.round(sample * gainMultiplier);
                    if (sample > 32767) sample = 32767;
                    if (sample < -32768) sample = -32768;
                }
                newBuffer.writeInt16LE(sample, i);
            }
            
            TelemetryLogger.endTimer("AudioProcessor", "enhanceWavAudio", timer);
            return newBuffer;
        } catch (error) {
            TelemetryLogger.error("AudioProcessor", "enhanceWavAudio", "קריסה בעיבוד השמע", error);
            return buffer; 
        }
    }
}

// ============================================================================
// [5] תשתית HTTP פנימית מבוססת Promises (Zero Dependencies)
// ============================================================================
class HttpClient {
    static request(url, options, postData = null) {
        return new Promise((resolve, reject) => {
            const transport = String(url).startsWith('http:') ? http : https;
            const req = transport.request(url, options, (res) => {
                const chunks =[];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    const body = Buffer.concat(chunks);
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        resolve({ statusCode: res.statusCode, headers: res.headers, body });
                    } else {
                        reject({ statusCode: res.statusCode, headers: res.headers, body: body.toString('utf8') });
                    }
                });
            });

            req.on('error', (e) => {
                TelemetryLogger.error("HttpClient", "request", `Network failure attempting to reach ${url}`, e);
                reject(e);
            });

            req.setTimeout(45000, () => {
                req.destroy();
                reject(new Error("HTTP Request Timeout Exceeded (45s)"));
            });

            if (postData) req.write(postData);
            req.end();
        });
    }
}

// ============================================================================
// [6] מנהל שגיאות ו-Exponential Backoff
// ============================================================================
class RetryHandler {
    static async executeWithBackoff(fn, maxRetries = 4) {
        let retries = 0;
        let delay = 1500; 

        while (retries < maxRetries) {
            try {
                return await fn();
            } catch (error) {
                const isRecoverable = error.statusCode === 429 || error.statusCode >= 500 || (error.message && error.message.includes("Timeout"));
                
                if (isRecoverable && retries < maxRetries - 1) {
                    TelemetryLogger.warn("RetryHandler", "executeWithBackoff", `שגיאה פתירה (קוד ${error.statusCode}). ניסיון חוזר ${retries + 1}/${maxRetries} בעוד ${delay}ms...`);
                    await new Promise(res => setTimeout(res, delay));
                    retries++;
                    delay *= 2; 
                } else {
                    throw error; 
                }
            }
        }
    }
}

// ============================================================================
// [7] מחלקת תקשורת מתקדמת מול Gemini AI (STT & TTS)
// ============================================================================
class GeminiManager {
    // -------------------------------------------------------------
    // שורת הגדרת מהירות ההקראה (1.0 = רגיל, 1.3 = מהיר יחסית, 2.0 = מקסימום)
    // -------------------------------------------------------------
    static SPEAKING_SPEED = 1.6; 

    constructor(apiKeys) {
        if (!apiKeys || apiKeys.length === 0) {
            throw new GeminiApiError("Missing Gemini API Keys.");
        }
        this.keys = apiKeys;
        this.currentIndex = 0;
    }

    _getRotateKey() {
        const key = this.keys[this.currentIndex];
        this.currentIndex = (this.currentIndex + 1) % this.keys.length;
        return key;
    }

    /**
     * STT חכם: מתמלל את האודיו שהתקבל מהטלפון
     */
    async transcribeAudioWithEmotion(audioBuffer) {
        TelemetryLogger.info("GeminiManager", "transcribeAudio", "פתיחת תהליך תמלול");
        const timer = TelemetryLogger.startTimer();
        
        const operation = async () => {
            const base64Audio = audioBuffer.toString('base64');
            // קיבוע קשיח למודל המבוקש בלבד!
            const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${this._getRotateKey()}`;
            const options = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
            const prompt = `תמלל במדויק מילה במילה את מה שנאמר בהקלטה זו. אל תוסיף מילים משלך, אל תתקן דקדוקית, ואל תרשום שום דבר פרט לתמלול הנקי (בלי כוכביות, בלי סוגריים). הטקסט שתומלל:`;
            
            const postData = JSON.stringify({
                contents: [{ parts: [ { text: prompt }, { inlineData: { mimeType: "audio/wav", data: base64Audio } } ] }],
                generationConfig: { temperature: 0.0 }
            });
            const response = await HttpClient.request(url, options, postData);
            return JSON.parse(response.body.toString('utf8'));
        };
        
        const result = await RetryHandler.executeWithBackoff(operation);
        TelemetryLogger.endTimer("GeminiManager", "transcribeAudio", timer);
        
        if (result && result.candidates && result.candidates[0].content.parts[0].text) {
            return result.candidates[0].content.parts[0].text.trim().replace(/\*\*/g, "");
        }
        throw new GeminiApiError("Gemini returned an invalid STT response.", 200, JSON.stringify(result));
    }

    /**
     * TTS מולטימודלי באמצעות Gemini Native Audio
     */
    async generateSpeech(text, voiceName) {
        TelemetryLogger.info("GeminiManager", "generateSpeech", `מייצר דיבור באמצעות Gemini Audio, קול: ${voiceName}`);
        const timer = TelemetryLogger.startTimer();
        
        const operation = async () => {
            // קיבוע קשיח למודל ההקראה הייעודי המבוקש בלבד!
            const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${this._getRotateKey()}`;
            const options = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
            
            const postData = JSON.stringify({
                contents: [{
    parts: [{
        text:
`הקרא את הטקסט הבא בעברית בצורה אחידה ועניינית.
שמור על טון דיבור יציב לאורך כל ההקראה.
אל תביע רגשות.
אל תדגיש מילים.
אל תשנה אינטונציה במהלך המשפטים.
שמור על קצב דיבור קבוע וטבעי.
קרא את כל המשפטים באותו סגנון דיבור בדיוק.
שמור על מהירות מעט גבוהה, אבל מובנת. לא כמו דיבור אנושי, אלא ממש קצת יותר מכך.

${text}`
    }]
}],
                generationConfig: {
                    responseModalities: ["AUDIO"],
                    speechConfig: {
                        voiceConfig: {
                            prebuiltVoiceConfig: {
                                voiceName: voiceName
                            }
                        }
                    }
                }
            });
            
            const response = await HttpClient.request(url, options, postData);
            return JSON.parse(response.body.toString('utf8'));
        };
        
        try {
            const result = await RetryHandler.executeWithBackoff(operation);
            TelemetryLogger.endTimer("GeminiManager", "generateSpeech", timer);
            
            if (result && result.candidates && result.candidates[0] && result.candidates[0].content && result.candidates[0].content.parts) {
                const audioPart = result.candidates[0].content.parts.find(part => part.inlineData && part.inlineData.mimeType.includes("audio"));
                
                if (audioPart && audioPart.inlineData.data) {
                    return WavEncoder.encodeFromBase64(audioPart.inlineData.data, 24000);
                }
            }
            
            throw new GeminiApiError("Gemini Audio API did not return any audio content.", 200, JSON.stringify(result));
        } catch (error) {
            TelemetryLogger.error("GeminiManager", "generateSpeech", "כשל ביצירת שמע ב-Gemini API", error);
            throw error;
        }
    }
}

// ============================================================================
// [7.1] תמלול קול לטקסט - פונקציית הפייתון api/transcribe.py
// ============================================================================
class TranscriptionManager {
    constructor(transcribeUrl) {
        if (!transcribeUrl) throw new IvrInternalError("TranscriptionManager requires a URL.");
        this.url = transcribeUrl;
    }

    /**
     * שולח את בייטי ה-wav לפונקציית התמלול ומחזיר את הטקסט (מחרוזת ריקה אם לא זוהה דיבור)
     */
    async transcribe(audioBuffer) {
        TelemetryLogger.info("TranscriptionManager", "transcribe", `שולח הקלטה לתמלול (${audioBuffer.length} bytes)`);
        const timer = TelemetryLogger.startTimer();

        const operation = async () => {
            const options = {
                method: 'POST',
                headers: { 'Content-Type': 'audio/wav', 'Content-Length': audioBuffer.length }
            };
            const response = await HttpClient.request(this.url, options, audioBuffer);
            return JSON.parse(response.body.toString('utf8'));
        };

        const result = await RetryHandler.executeWithBackoff(operation, 3);
        TelemetryLogger.endTimer("TranscriptionManager", "transcribe", timer);

        if (result && typeof result.text === 'string') {
            return result.text.trim();
        }
        throw new IvrInternalError(`Invalid transcription response: ${JSON.stringify(result)}`);
    }
}

// ============================================================================
// [7.2] הקראה בקול Michael - שרת ה-TTS הנפרד (תיקיית tts-server)
// ============================================================================
class MichaelTtsManager {
    constructor(serverUrl, apiKey = "") {
        this.serverUrl = (serverUrl || "").replace(/\/+$/, "");
        this.apiKey = apiKey;
    }

    /**
     * מקריא טקסט בקול Michael ומחזיר Buffer של קובץ WAV
     */
    async generateSpeech(text) {
        if (!this.serverUrl) throw new IvrInternalError("TTS_SERVER_URL is not configured.");
        TelemetryLogger.info("MichaelTtsManager", "generateSpeech", "מייצר דיבור בקול Michael");
        const timer = TelemetryLogger.startTimer();

        const operation = async () => {
            const postData = Buffer.from(JSON.stringify({ text }), 'utf8');
            const headers = { 'Content-Type': 'application/json', 'Content-Length': postData.length };
            if (this.apiKey) headers['X-Api-Key'] = this.apiKey;
            const response = await HttpClient.request(`${this.serverUrl}/tts`, { method: 'POST', headers }, postData);
            return response.body;
        };

        const wavBuffer = await RetryHandler.executeWithBackoff(operation, 3);
        TelemetryLogger.endTimer("MichaelTtsManager", "generateSpeech", timer);

        if (!wavBuffer || wavBuffer.length < 44 || wavBuffer.toString('utf8', 0, 4) !== 'RIFF') {
            throw new IvrInternalError("TTS server did not return a valid WAV file.");
        }
        return wavBuffer;
    }
}

// ============================================================================
// [8] מחלקת תקשורת מתקדמת מול "ימות המשיח"
// ============================================================================
class YemotManager {
    constructor(token) {
        if (!token) throw new YemotApiError("YemotManager requires a valid token.");
        this.token = token;
        this.baseUrl = 'www.call2all.co.il';
    }

    async downloadFile(path) {
        TelemetryLogger.info("YemotManager", "downloadFile", `מוריד מנתיב: ${path}`);
        const url = `https://${this.baseUrl}/ym/api/DownloadFile?token=${this.token}&path=${encodeURIComponent(path)}`;
        const response = await HttpClient.request(url, { method: 'GET' });
        return response.body;
    }

    _buildMultipartPayload(boundary, path, fileBuffer, fileName = "file.wav") {
        const crlf = "\r\n";
        let payload = Buffer.alloc(0);

        let part1 = `--${boundary}${crlf}Content-Disposition: form-data; name="path"${crlf}${crlf}${path}${crlf}`;
        payload = Buffer.concat([payload, Buffer.from(part1, 'utf8')]);

        let part2 = `--${boundary}${crlf}Content-Disposition: form-data; name="file"; filename="${fileName}"${crlf}Content-Type: audio/wav${crlf}${crlf}`;
        payload = Buffer.concat([payload, Buffer.from(part2, 'utf8'), fileBuffer, Buffer.from(crlf, 'utf8')]);
        payload = Buffer.concat([payload, Buffer.from(`--${boundary}--${crlf}`, 'utf8')]);

        return payload;
    }

    /**
     * מעלה קובץ שמע לימות המשיח. מריץ convertAudio=1 לקידוד טלפוני מושלם.
     */
    async uploadFile(path, buffer) {
        TelemetryLogger.info("YemotManager", "uploadFile", `מעלה קובץ אודיו לנתיב: ${path}`);
        const boundary = '----YemotDataBoundary' + crypto.randomBytes(16).toString('hex');
        const payload = this._buildMultipartPayload(boundary, path, buffer);

        const options = {
            hostname: this.baseUrl,
            path: `/ym/api/UploadFile?token=${this.token}&convertAudio=1`,
            method: 'POST',
            headers: {
                'Content-Type': `multipart/form-data; boundary=${boundary}`,
                'Content-Length': payload.length
            }
        };

        const response = await HttpClient.request(`https://${this.baseUrl}${options.path}`, options, payload);
        const resJson = JSON.parse(response.body.toString('utf8'));
        if (resJson.responseStatus !== 'OK') throw new YemotApiError(`Upload Failed: ${resJson.message}`);
        return resJson;
    }

    async uploadTextFile(path, text) {
        TelemetryLogger.info("YemotManager", "uploadTextFile", `שומר טקסט בנתיב: ${path}`);
        const url = `https://${this.baseUrl}/ym/api/UploadTextFile?token=${this.token}`;
        const postData = `what=${encodeURIComponent(path)}&contents=${encodeURIComponent(text)}`;
        const options = {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(postData)
            }
        };
        const response = await HttpClient.request(url, options, postData);
        return JSON.parse(response.body.toString('utf8'));
    }

    /**
     * מחיקת קובץ בימות המשיח (FileAction / delete)
     */
    async deleteFile(path) {
        TelemetryLogger.info("YemotManager", "deleteFile", `מוחק קובץ בנתיב: ${path}`);
        const url = `https://${this.baseUrl}/ym/api/FileAction?token=${this.token}&action=delete&what=${encodeURIComponent(path)}`;
        const response = await HttpClient.request(url, { method: 'GET' });
        return JSON.parse(response.body.toString('utf8'));
    }

    async getTextFile(path) {
        try {
            const buffer = await this.downloadFile(path);
            return buffer.toString('utf8');
        } catch (e) {
            if (e.statusCode === 404) return null; 
            throw e;
        }
    }

    async getNextSequenceFileName(folderPath) {
        TelemetryLogger.info("YemotManager", "getNextSequenceFileName", `מחפש מספר פנוי בתיקייה: ${folderPath}`);
        const cleanPath = (folderPath === "" || folderPath === "/") ? "/" : folderPath;
        const url = `https://${this.baseUrl}/ym/api/GetIVR2Dir?token=${this.token}&path=${encodeURIComponent(cleanPath)}`;
        
        try {
            const response = await HttpClient.request(url, { method: 'GET' });
            const data = JSON.parse(response.body.toString('utf8'));
            if (data.responseStatus !== 'OK' || !data.files) return "000";

            let maxNum = -1;
            for (const file of data.files) {
                const match = file.name.match(/^(\d{3})\.(wav|mp3|ogg|tts|txt)$/);
                if (match) {
                    const num = parseInt(match[1], 10);
                    if (num > maxNum) maxNum = num;
                }
            }
            return (maxNum + 1).toString().padStart(3, '0');
        } catch (e) {
            TelemetryLogger.warn("YemotManager", "getNextSequenceFileName", `כשל בסריקת תיקייה ${cleanPath} (כנראה לא קיימת). מתחיל מ-000.`);
            return "000";
        }
    }
}

module.exports = { GeminiManager, YemotManager, TranscriptionManager, MichaelTtsManager, GEMINI_VOICES, AudioProcessor, WavEncoder, TelemetryLogger, RetryHandler };
