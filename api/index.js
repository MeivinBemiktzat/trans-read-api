/**
 * @file api/index.js
 * @version 20.0.0 (Ultimate Enterprise Architecture - Production Ready)
 * @description מודול IVR חכם המחבר את מערכת הטלפוניה של "ימות המשיח" למודלי ה-AI של גוגל (Gemini).
 * * יכולות ארכיטקטורה מורחבות ומיוצבות:
 * 1. מנגנון ניתוב דו-מסלולי מתוקן:
 * - מנהל מערכת: עובר מסלול עריכה, בחירת קריין, שלוחת יעד וסוג קובץ.
 * - מאזין רגיל: מקבל השמעה מקדימה של הודעתו ותפריט בחירה אינטראקטיבי (1/2/3).
 * 2. פתרון מוחלט לכפל ההקראות על ידי ניקוי PlaybackType ובידוד מנועי ה-TTS וה-Read.
 * 3. הסרת המילה "שגיאה" או "כוכבית" בהקראת שלוחות פנימיות והחלפתה בצליל ביפ רשמי M1006.
 * 4. שימוש קשיח ומאובטח במודלים הרשמיים בלבד (gemini-3.1-flash-lite לתמלול ו-gemini-2.5-flash-preview-tts לייצור שמע).
 * 5. ניהול טלמטריה מלא ורישום לוגים קריטי לכל שלב ומעבר במכונת המצבים.
 */

const { GeminiManager, YemotManager, GEMINI_VOICES, TelemetryLogger } = require('./core');

// ============================================================================
// הגדרות סביבה גלובליות וקבועי מערכת (Global Constants)
// ============================================================================
const GEMINI_API_KEY = process.env.GEMINI_API_KEYS || "";
const YEMOT_TOKEN = process.env.YEMOT_TOKEN || "";
const DEFAULT_SYSTEM_LANG = "he-IL";
const TEMP_FOLDER = "Smartel/Temp";

// מודלים מאושרים לשימוש על פי הגדרות הארכיטקטורה
const MODEL_STT = "gemini-3.1-flash-lite";
const MODEL_TTS = "gemini-2.5-flash-preview-tts";

/**
 * מחלקה לבניית פקודות תגובה דינמיות בפורמט התואם במדויק את פרוטוקול ימות המשיח.
 */
class YemotCommandBuilder {
    constructor(actionType = "read") {
        this.actionType = actionType;
        this.commands = [];
        this.readParameters = "";
    }

    /**
     * הוספת טקסט רגיל להקראה או להצגה במערכת
     */
    addText(text) {
        if (!text) return this;
        // ניקוי תגים או תווים מיוחדים שעלולים לשבש את הפרוטוקול
        const cleanText = text.replace(/[|&`$]/g, "");
        this.commands.push(`t-${cleanText}`);
        return this;
    }

    /**
     * הוספת קובץ שמע להשמעה מתוך מערכת הקבצים של ימות המשיח
     */
    addFile(filePath) {
        if (!filePath) return this;
        this.commands.push(`f-${filePath}`);
        return this;
    }

    /**
     * הגדרת פרמטרים מתקדמים לקליטת מקשים מהמחייג (Advanced Read Digits)
     */
    setReadDigitsAdvanced(varName, minDigits = 1, maxDigits = 1, timeoutSec = 7, replaceExisting = true, returnToRoot = false) {
        this.actionType = "read";
        const replaceFlag = replaceExisting ? "yes" : "no";
        const rootFlag = returnToRoot ? "yes" : "no";
        this.readParameters = `${varName},${replaceFlag},${minDigits},${maxDigits},${timeoutSec},Digits,yes,${rootFlag},/,`;
        return this;
    }

    /**
     * הגדרת פקודה להקלטת שמע מהמשתמש ושליחתה לתיקייה זמנית
     */
    setUserAudioRecord(folderPath, fileName, maxTimeSec = 300) {
        this.actionType = "read";
        this.readParameters = `user_audio_record,yes,record,/${folderPath},${fileName},no,yes,no,`;
        return this;
    }

    /**
     * הגדרת מעבר ישיר לשלוחה או תיקייה אחרת במערכת ה-IVR
     */
    addGoToFolder(folderPath) {
        this.actionType = "go_to_folder";
        this.commands = [folderPath];
        return this;
    }

    /**
     * בניית מחרוזת התגובה הסופית (Serialization)
     */
    build() {
        if (this.actionType === "go_to_folder") {
            return `go_to_folder=${this.commands[0] || "/"}`;
        }
        if (this.actionType === "id_list_message") {
            const joinedCommands = this.commands.join(".");
            return `id_list_message=${joinedCommands}`;
        }
        
        // ברירת מחדל: פקודת קריאת נתונים (read)
        const joinedCommands = this.commands.join(".");
        return `read=${joinedCommands}=${this.readParameters}`;
    }
}

/**
 * פונקציית עזר לניקוי ונרמול נתיבי תיקיות ושלוחות פנימיות
 */
function cleanAndSanitizeFolder(folderPath) {
    if (!folderPath) return "";
    let clean = folderPath.trim();
    if (clean === "0" || clean === "0#") return "";
    // הסרת לוכסנים כפולים או מיותרים בתחילה ובסוף
    clean = clean.replace(/^\/+|\/+$/g, "");
    return clean;
}

// ============================================================================
// ה-Handler המרכזי של שרת ה-IVR (Main Serverless Function Handler)
// ============================================================================
export default async function handler(req, res) {
    const startTime = Date.now();
    TelemetryLogger.info("MainHandler", "ExecutionStart", "מתחיל עיבוד פנייה חדשה משרת ימות המשיח");

    // חילוץ פרמטרי הבקשה (תמיכה ב-GET וב-POST)
    const query = req.method === 'POST' ? req.body : req.query;

    if (!query || Object.keys(query).length === 0) {
        TelemetryLogger.warn("MainHandler", "EmptyRequest", "התקבלה בקשה ריקה ללא פרמטרים. מחזיר סטטוס תקין שקט.");
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(200).send("שירות פעיל");
    }

    // משתני ליבה של השיחה הנוכחית מימות המשיח
    const ApiCallId = query.ApiCallId || `unknown_${Date.now()}`;
    const userAudioRecordPath = query.user_audio_record; 
    const phone = query.ApiPhone || "חסוי";

    // הגדרות קבועות המגיעות מקובץ ה-ext.ini של השלוחה
    const defaultSaveFolderConfig = query.default_save_folder || "";
    const managerPhoneNumbersConfig = query.manager_phone_numbers || "";

    TelemetryLogger.info("MainHandler", "SessionContext", `CallId: ${ApiCallId} | Phone: ${phone} | AudioPath: ${userAudioRecordPath}`);

    try {
        // אתחול מנהלי הממשקים (Gemini & Yemot)
        const gemini = new GeminiManager(GEMINI_API_KEY, MODEL_STT, MODEL_TTS);
        // חילוץ דינמי של הטוקן - קודם מהבקשה של ה-IVR ואז ממשתני הסביבה
const yemotToken = query.yemot_token || query.token || process.env.YEMOT_TOKEN;

if (!yemotToken) {
    TelemetryLogger.error("MainHandler", "TokenMissing", "שגיאה: לא התקבל טוקן של ימות המשיח בבקשה ולא מוגדר משתנה סביבה!");
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).send("&id_list_message=t-שגיאת מערכת, הטוקן חסר");
}

// אתחול ה-Manager עם הטוקן שנמצא בהצלחה
const yemot = new YemotManager(yemotToken);

        // בדיקה דינמית האם המשתמש הנוכחי מוגדר כמנהל מערכת
        let isAdmin = false;
        if (managerPhoneNumbersConfig) {
            const adminList = managerPhoneNumbersConfig.split(',').map(num => num.trim());
            isAdmin = adminList.includes(phone);
        }

        TelemetryLogger.info("MainHandler", "AuthorizationCheck", `האם המשתמש מנהל? ${isAdmin}`);

        // ============================================================================
        // קביעת השלב הנוכחי בשיחה (State Machine) - מעודכן למסלול מאזין חכם (שלב 150)
        // ============================================================================
        let currentStage = 100;

        if (userAudioRecordPath) {
            if (!isAdmin) {
                // מסלול מאזין רגיל
                if (!query.ListenerApprovalChoice) {
                    currentStage = 100; // סיים הקלטה, צריך לעבד אותה ותמלל
                } else {
                    currentStage = 150; // הקיש בתפריט האישור, עובר לעיבוד הבחירה הדינמית
                }
            } else {
                // מסלול מנהל מערכת
                if (!query.VoiceChoiceAdmin) {
                    currentStage = 100;
                } else if (query.VoiceChoiceAdmin === "2" && !query.VoiceGender) {
                    currentStage = 200;
                } else if (query.VoiceGender && !query.AdminVoiceIndex) {
                    currentStage = 210;
                } else if (query.AdminVoiceIndex && !query.TargetFolderDefault) {
                    currentStage = 220;
                } else if (query.TargetFolderDefault && !query.FolderApproved) {
                    currentStage = 250;
                } else if (query.FolderApproved && !query.SaveTypeChoice) {
                    currentStage = 300;
                } else if (query.SaveTypeChoice === "2" && !query.SystemMessageNumber) {
                    currentStage = 301;
                } else {
                    currentStage = 310;
                }
            }
        }

        TelemetryLogger.info("MainHandler", "StageDetermination", `נקבע שלב עבודה נוכחי: ${currentStage}`);

        let responseBuilder = new YemotCommandBuilder();

        // ============================================================================
        // מנוע הטיפול בשלבי השיחה (Switch Stages Engine)
        // ============================================================================
        switch (currentStage) {
            case 100:
                // --------------------------------------------------------------------
                // שלב 100: עיבוד ראשוני של קובץ השמע המוקלט מהטלפון
                // --------------------------------------------------------------------
                if (!userAudioRecordPath) {
                    TelemetryLogger.info("MainHandler", "Stage100_NoAudio", "לא נמצא קובץ הקלטה, מבקש מהמשתמש להקליט");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לא התקבלה הקלטה תקינה. אנא הקליטו את הודעתכם לאחר הצליל ובסיום הקישו סולמית")
                        .setUserAudioRecord(TEMP_FOLDER, `${ApiCallId}_main`);
                    break;
                }

                TelemetryLogger.info("MainHandler", "Stage100_Processing", "מוריד קובץ שמע מימות המשיח ומעביר לתמלול");
                
                // הורדת הקובץ מימות המשיח ותמלולו ב-gemini-3.1-flash-lite בלבד
                const downloadedAudioBuffer = await yemot.downloadFile(`ivr2:${userAudioRecordPath}`);
                const transcribedText = await gemini.transcribeAudioWithEmotion(downloadedAudioBuffer);
                
                TelemetryLogger.info("MainHandler", "Stage100_TranscriptionDone", `תוצאת תמלול: ${transcribedText}`);

                // שמירת הטקסט המתומלל בקובץ זמני בימות המשיח לשימוש בשלבים הבאים
                await yemot.uploadFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`, Buffer.from(transcribedText, 'utf8'));

                if (!isAdmin) {
                    // זרימת מאזין: מייצרים עבורו שמע להשמעה מקדימה בקול ברירת מחדל (Schedar)
                    TelemetryLogger.info("MainHandler", "ListenerRoute_Preview", "מאזין סיים הקלטה - מייצר השמעה מקדימה נקייה");
                    
                    const listenerInstruction = `Say monotonically, neutrally, flatly and slightly fast: ${transcribedText}`;
                    const previewAudioBuffer = await gemini.generateSpeech(listenerInstruction, "Schedar");
                    
                    const previewWavPath = `ivr2:${TEMP_FOLDER}/${ApiCallId}_listener_preview.wav`;
                    await yemot.uploadFile(previewWavPath, previewAudioBuffer);

                    // השמעת ההקראה שנוצרה והצגת תפריט הבחירה החדש והאינטראקטיבי
                    responseBuilder = new YemotCommandBuilder("read")
                        .addFile(`${TEMP_FOLDER}/${ApiCallId}_listener_preview`)
                        .addText("לאישור הקישו 1, להקלטה מחדש הקישו 2, לביטול וחזרה לתפריט הראשי הקישו 3")
                        .setReadDigitsAdvanced("ListenerApprovalChoice", 1, 1, 10, true, false);
                } else {
                    // זרימת מנהל: מעבר לבחירת סוג הקריין
                    TelemetryLogger.info("MainHandler", "AdminRoute", "מנהל סיים הקלטה - מעבר לבחירת קריין ומסלול עריכה");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("התמלול הושלם בהצלחה. להקראה בקול הקריין ברירת המחדל הקישו 1 לבחירת קול קריין אחר הקישו 2")
                        .setReadDigitsAdvanced("VoiceChoiceAdmin", 1, 1, 10, true, false);
                }
                break;

            case 150:
                // --------------------------------------------------------------------
                // שלב 150: עיבוד בחירת המאזין (אישור ושמירה / הקלטה מחדש / ביטול)
                // --------------------------------------------------------------------
                const listenerChoice = query.ListenerApprovalChoice;
                TelemetryLogger.info("MainHandler", "ListenerChoiceProcessing", `מאזין הקיש אפשרות: ${listenerChoice}`);

                if (listenerChoice === "1") {
                    // מקש 1: אישור ושמירה אוטומטית בשלוחה המוגדרת, וחזרה מיידית לתפריט הראשי
                    TelemetryLogger.info("MainHandler", "ListenerApproved", "המאזין אישר את התוצאה. מעביר לשמירה סופית.");
                    
                    const previewWav = `ivr2:${TEMP_FOLDER}/${ApiCallId}_listener_preview.wav`;
                    const finalAudio = await yemot.downloadFile(previewWav);
                    
                    const cleanFolder = cleanAndSanitizeFolder(defaultSaveFolderConfig);
                    const nextSeqFile = await yemot.getNextSequenceFileName(cleanFolder || "/");
                    
                    const finalUploadPath = cleanFolder ? `ivr2:/${cleanFolder}/${nextSeqFile}.wav` : `ivr2:/${nextSeqFile}.wav`;
                    await yemot.uploadFile(finalUploadPath, finalAudio);

                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText(`ההקראה נשמרה בהצלחה בשלוחה מספר ${nextSeqFile} תודה ולהתראות`)
                        .addGoToFolder("/"); // חזרה מיידית לתפריט הראשי של המערכת
                } 
                else if (listenerChoice === "2") {
                    // מקש 2: חזרה לתחילת התהליך (ביצוע הקלטה מחדש בשלוחה הנוכחית)
                    TelemetryLogger.info("MainHandler", "ListenerRetry", "המאזין ביקש להקליט מחדש. מאתחל פקודת הקלטה.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקליטו את הודעתכם מחדש לאחר הצליל ובסיום הקישו סולמית")
                        .setUserAudioRecord(TEMP_FOLDER, `${ApiCallId}_main`);
                } 
                else {
                    // מקש 3 או כל מקש אחר: ביטול מוחלט וחזרה לתפריט הראשי ללא שמירת קבצים
                    TelemetryLogger.info("MainHandler", "ListenerCancelled", "המאזין ביטל את ההקלטה או בחר לצאת.");
                    responseBuilder = new YemotCommandBuilder("go_to_folder")
                        .addGoToFolder("/");
                }
                break;

            case 200:
                // --------------------------------------------------------------------
                // שלב 200: עיבוד בחירת הקריין של מנהל המערכת
                // --------------------------------------------------------------------
                if (query.VoiceChoiceAdmin === "1") {
                    TelemetryLogger.info("MainHandler", "AdminVoiceDefault", "מנהל בחר בקריין ברירת מחדל. עובר להקשת שלוחת יעד.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר השלוחה לשמירה. לשמירה פנימית הקישו כוכבית בין השלוחות ובסיום הקישו סולמית. לשמירה בתיקייה הראשית הקישו אפס וסולמית")
                        .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                } else if (query.VoiceChoiceAdmin === "2") {
                    TelemetryLogger.info("MainHandler", "AdminVoiceCustom", "מנהל בחר לבחור קריין באופן ידני. עובר לבחירת מגדר.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לבחירת קול של גבר הקישו 1 לבחירת קול של אישה הקישו 2")
                        .setReadDigitsAdvanced("VoiceGender", 1, 1, 10, true, false);
                } else {
                    TelemetryLogger.warn("MainHandler", "AdminVoiceInvalid", "הוקש מקש לא חוקי בתפריט בחירת קריין מנהל.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית. להקראה בקול הקריין ברירת המחדל הקישו 1 לבחירת קול קריין אחר הקישו 2")
                        .setReadDigitsAdvanced("VoiceChoiceAdmin", 1, 1, 10, true, false);
                }
                break;

            case 210:
                // --------------------------------------------------------------------
                // שלב 210: בחירת מגדר הקריין על ידי מנהל המערכת
                // --------------------------------------------------------------------
                if (query.VoiceGender === "1") {
                    TelemetryLogger.info("MainHandler", "AdminGenderMale", "מנהל בחר במגדר גבר. מציג רשימת קריינים זמינים.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("הקישו את מספר הקריין הרצוי מתוך הרשימה ובסיום סולמית")
                        .setReadDigitsAdvanced("AdminVoiceIndex", 1, 2, 10, true, false);
                } else {
                    TelemetryLogger.info("MainHandler", "AdminGenderFemale_Fallback", "מנהל בחר במגדר אישה (לא זמין - מבצע Fallback לגבר).");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("קולות נשים אינם זמינים כעת. חוזר לבחירת קול של גבר. אנא הקישו את מספר הקריין הרצוי ובסיום סולמית")
                        .setReadDigitsAdvanced("AdminVoiceIndex", 1, 2, 10, true, false);
                }
                break;

            case 220:
                // --------------------------------------------------------------------
                // שלב 220: מעבר להקשת שלוחת היעד לאחר שמנהל בחר קריין ידנית
                // --------------------------------------------------------------------
                TelemetryLogger.info("MainHandler", "AdminTargetFolderPrompt", "מנהל סיים בחירת קריין ידני. מבקש שלוחת יעד.");
                responseBuilder = new YemotCommandBuilder("read")
                    .addText("אנא הקישו את מספר השלוחה לשמירה. לשמירה פנימית הקישו כוכבית בין השלוחות ובסיום הקישו סולמית. לשמירה בתיקייה הראשית הקישו אפס וסולמית")
                    .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                break;

            case 250:
                // --------------------------------------------------------------------
                // שלב 250: תפריט אישור השלוחה (תיקון מלא: בלי קול רובוטי, בלי המילה "שגיאה")
                // --------------------------------------------------------------------
                let targetFolder = query.TargetFolderDefault;
                if (!targetFolder) {
                    TelemetryLogger.warn("MainHandler", "Stage250_MissingFolder", "לא התקבלה שלוחת יעד תקינה. מחזיר להקשה חוזרת.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("שלוחה לא חוקית. אנא הקישו את מספר השלוחה לשמירה")
                        .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                    break;
                }

                TelemetryLogger.info("MainHandler", "Stage250_AnalyseFolder", `מנתח את השלוחה המבוקשת לאישור: ${targetFolder}`);

                // בנייה דינמית נקייה של פקודת ה-read של ימות המשיח (השמעה על ידי הקריין הנייטיב של ה-IVR)
                responseBuilder = new YemotCommandBuilder("read");
                responseBuilder.addText("הקשתם שלוחה. ");

                // פירוק לפי כוכביות והחדרת קובץ ביפ המערכת M1006 במקום המילה "שגיאה" או "כוכבית"
                const folderParts = targetFolder.split('*');
                folderParts.forEach((part, index) => {
                    if (part) {
                        responseBuilder.addText(`${part}. `);
                    }
                    if (index < folderParts.length - 1) {
                        responseBuilder.addFile("M1006"); // השמעת צליל ביפ המערכת הרשמי ללא הקראת מילים משבשות
                    }
                });

                responseBuilder.addText("לאישור הקישו 1 לשינוי הקישו 2")
                               .setReadDigitsAdvanced("FolderApproved", 1, 1, 10, true, false);
                break;

            case 300:
                // --------------------------------------------------------------------
                // שלב 300: בדיקת סטטוס אישור השלוחה על ידי מנהל המערכת
                // --------------------------------------------------------------------
                if (query.FolderApproved === "1") {
                    TelemetryLogger.info("MainHandler", "AdminFolderApproved", "המנהל אישר את מספר השלוחה. עובר לבחירת סוג קובץ.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לשמירת השמע כקובץ רגיל בשלוחה הקישו 1 לשמירה כהודעת מערכת בשלוחה זו הקישו 2")
                        .setReadDigitsAdvanced("SaveTypeChoice", 1, 1, 10, true, false);
                } else {
                    TelemetryLogger.info("MainHandler", "AdminFolderRejected", "המנהל דחה את מספר השלוחה. מחזיר להקשה מחודשת.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר השלוחה לשמירה מחדש ובסיום הקישו סולמית")
                        .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                }
                break;

            case 301:
                // --------------------------------------------------------------------
                // שלב 301: יצירת הדיבור הסופי למנהל בקול שנבחר ושמירה כקובץ רגיל
                // --------------------------------------------------------------------
                const saveType = query.SaveTypeChoice;
                if (saveType !== "1" && saveType !== "2") {
                    TelemetryLogger.warn("MainHandler", "AdminSaveTypeInvalid", "הוקש מקש לא חוקי בתפריט סוג קובץ שמירה.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית לשמירה כקובץ רגיל הקישו 1 להודעת מערכת הקישו 2")
                        .setReadDigitsAdvanced("SaveTypeChoice", 1, 1, 10, true, false);
                    break;
                }

                TelemetryLogger.info("MainHandler", "Stage301_Generation", "מושך את הטקסט המתומלל ומייצר קובץ TTS סופי למנהל");
                const transcribedTextForTts = await yemot.getTextFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`);

                // קביעת קול המנהל על בסיס הבחירה (Fallback ל-Schedar במידה ולא נבחר)
                let chosenVoiceId = "Schedar";
                const rawVoiceIndex = query.AdminVoiceIndex;
                if (rawVoiceIndex) {
                    const chosenVoiceIndex = parseInt(rawVoiceIndex, 10) - 1;
                    if (GEMINI_VOICES.MALE[chosenVoiceIndex]) {
                        chosenVoiceId = GEMINI_VOICES.MALE[chosenVoiceIndex].id;
                    }
                }

                // יצירת קובץ השמע הסופי ב-gemini-2.5-flash-preview-tts בלבד (ללא תגים כפולים)
                const adminTtsInstruction = `Say monotonically, neutrally, flatly and slightly fast: ${transcribedTextForTts}`;
                const finalTtsBuffer = await gemini.generateSpeech(adminTtsInstruction, chosenVoiceId);

                let targetFolderFinal = query.TargetFolderDefault === "0" ? "" : query.TargetFolderDefault;
                const cleanFolderFinal = cleanAndSanitizeFolder(targetFolderFinal);

                if (saveType === "1") {
                    // אפשרות 1: שמירה כקובץ רגיל בשלוחה המיועדת וחזרה מיידית לתפריט הראשי
                    TelemetryLogger.info("MainHandler", "SaveAsRegularFile", `שומר קובץ רצף חדש בתיקייה: ${cleanFolderFinal || "/"}`);
                    const nextSeqFile = await yemot.getNextSequenceFileName(cleanFolderFinal || "/");
                    const finalUploadPath = cleanFolderFinal ? `ivr2:/${cleanFolderFinal}/${nextSeqFile}.wav` : `ivr2:/${nextSeqFile}.wav`;
                    await yemot.uploadFile(finalUploadPath, finalTtsBuffer);

                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText(`הקובץ נשמר בהצלחה כקובץ מספר ${nextSeqFile} תודה ולהתראות`)
                        .addGoToFolder("/");
                } else {
                    // אפשרות 2: מעבר להקשת מספר הודעת מערכת מוגדרת מראש
                    TelemetryLogger.info("MainHandler", "GoToSystemMessagePrompt", "מנהל בחר בשמירה כהודעת מערכת. מבקש מספר הודעה.");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר הודעת המערכת בארבע ספרות ובסיום הקישו סולמית")
                        .setReadDigitsAdvanced("SystemMessageNumber", 4, 4, 10, true, false);
                }
                break;

            case 310:
                // --------------------------------------------------------------------
                // שלב 310: שמירת הודעת מערכת ספציפית (MXXXX) עבור מנהל המערכת
                // --------------------------------------------------------------------
                const sysMsgNum = query.SystemMessageNumber;
                if (!sysMsgNum || sysMsgNum.length !== 4) {
                    TelemetryLogger.warn("MainHandler", "SystemMessageNumberInvalid", `מספר הודעה לא חוקי: ${sysMsgNum}`);
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("מספר הודעה לא תקין אנא הקישו ארבע ספרות של מספר הודעת המערכת ובסיום סולמית")
                        .setReadDigitsAdvanced("SystemMessageNumber", 4, 4, 10, true, false);
                    break;
                }

                TelemetryLogger.info("MainHandler", "Stage310_SystemMessageSave", `מייצר ומחליף את הודעת מערכת M${sysMsgNum}`);
                const cachedText = await yemot.getTextFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`);
                
                let voiceIdForSystem = "Schedar";
                if (query.AdminVoiceIndex) {
                    const idx = parseInt(query.AdminVoiceIndex, 10) - 1;
                    if (GEMINI_VOICES.MALE[idx]) voiceIdForSystem = GEMINI_VOICES.MALE[idx].id;
                }

                const systemTtsInstruction = `Say monotonically, neutrally, flatly and slightly fast: ${cachedText}`;
                const systemAudioBuffer = await gemini.generateSpeech(systemTtsInstruction, voiceIdForSystem);

                let targetFolderSys = query.TargetFolderDefault === "0" ? "" : query.TargetFolderDefault;
                const cleanSysFolder = cleanAndSanitizeFolder(targetFolderSys);
                
                const finalSysUploadPath = cleanSysFolder ? `ivr2:/${cleanSysFolder}/M${sysMsgNum}.wav` : `ivr2:/M${sysMsgNum}.wav`;
                await yemot.uploadFile(finalSysUploadPath, systemAudioBuffer);

                responseBuilder = new YemotCommandBuilder("id_list_message")
                    .addText(`הודעת המערכת אֵם ${sysMsgNum} עודכנה בהצלחה תודה ולהתראות`)
                    .addGoToFolder("/");
                break;
        }

        // ============================================================================
        // בניית התגובה וביצוע Serialization של המצב (State Persistence)
        // ============================================================================
        let yemotFinalResponse = responseBuilder.build();
        const duration = Date.now() - startTime;
        TelemetryLogger.info("MainHandler", "ExecutionSuccess", `העיבוד הושלם בהצלחה בתוך ${duration}ms. בונה שרשור משתנים.`);

        if (responseBuilder.actionType === "read") {
            // שרשור משתנים קבועים לשמירה על הגדרות השלוחה המקוריות
            yemotFinalResponse += `&api_add_88=manager_phone_numbers=${encodeURIComponent(managerPhoneNumbersConfig)}`;
            yemotFinalResponse += `&api_add_89=default_save_folder=${encodeURIComponent(defaultSaveFolderConfig)}`;
            
            // שמירת מצב זרימת המאזין האינטראקטיבי החדש (מניעת איבוד מצב השיחה)
            if (query.ListenerApprovalChoice) yemotFinalResponse += `&api_add_99=ListenerApprovalChoice=${query.ListenerApprovalChoice}`;
            
            // שמירת מצב זרימת מנהל המערכת בין המעברים וההקשות השונות
            if (query.VoiceGender) yemotFinalResponse += `&api_add_98=VoiceGender=${query.VoiceGender}`;
            if (query.VoiceIndex) yemotFinalResponse += `&api_add_97=VoiceIndex=${query.VoiceIndex}`;
            if (query.TargetFolderDefault) yemotFinalResponse += `&api_add_96=TargetFolderDefault=${query.TargetFolderDefault}`;
            if (query.SaveTypeChoice) yemotFinalResponse += `&api_add_95=SaveTypeChoice=${query.SaveTypeChoice}`;
            if (query.SystemMessageNumber) yemotFinalResponse += `&api_add_94=SystemMessageNumber=${query.SystemMessageNumber}`;
            if (query.VoiceChoiceAdmin) yemotFinalResponse += `&api_add_93=VoiceChoiceAdmin=${query.VoiceChoiceAdmin}`;
            if (query.AdminVoiceIndex) yemotFinalResponse += `&api_add_92=AdminVoiceIndex=${query.AdminVoiceIndex}`;
            if (query.FolderApproved) yemotFinalResponse += `&api_add_91=FolderApproved=${query.FolderApproved}`;
        }

        // שליחת התגובה המובנית והמתוזמנת בחזרה אל שרתי ימות המשיח
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(200).send(yemotFinalResponse);

    } catch (error) {
        // טיפול שורשי ותיעוד שגיאות קריטיות בזמן ריצה
        TelemetryLogger.error("MainHandler", "CriticalError", "קריסת שרת חמורה במהלך ניהול שלבי ה-IVR:", error);
        
        try {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            return res.status(200).send("id_list_message=t-זיהינו בעיה קטנה, נטפל בה בהקדם האפשרי.go_to_folder=/");
        } catch (innerError) {
            TelemetryLogger.error("MainHandler", "ResponseFailure", "נכשלה שליחת הודעת השגיאה למחייג:", innerError);
            return res.status(500).end();
        }
    }
}
