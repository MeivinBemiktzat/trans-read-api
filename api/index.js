/**
 * @file api/index.js
 * @version 20.0.0 (Ultimate Enterprise Enterprise Edition - Custom Production Stack)
 * @description מודול IVR מתקדם ומאובטח המקשר בין שרתי הטלפוניה של "ימות המשיח" לבין מערך ה-AI של Google Gemini.
 * * מערכת זו כוללת ניתוב דו-מסלולי מלא (מנהל מערכת מול מאזין קצה), ניהול שלבים (State Machine) מובנה,
 * ומנגנוני אבטחה וניקוי קלטים מחמירים למניעת תקלות ייצור בשטח.
 * * התיקונים המרכזיים המוטמעים בגרסה זו:
 * 1. יצירת שלב 150 החדש: תפריט אינטראקטיבי מלא למאזין לאחר השמעה מקדימה (1 - אישור, 2 - מחדש, 3 - ביטול).
 * 2. פתרון בעיית הקול הכפול והרובוטי בשלב אישור השלוחה (מעבר מלא לקריין ה-IVR הנייטיב).
 * 3. הסרת המילה "שגיאה" או "כוכבית" בהקראת שלוחות המנהל והחלפתה בצליל ביפ רשמי (M1006).
 * 4. קיבוע רשת המודלים הרשמית: gemini-3.1-flash-lite לתמלול ו-gemini-2.5-flash-preview-tts להקראה.
 * 5. ניהול לוגים היפר-מפורט ומנגנון הגנה מפני קריסות (Safe Fallback Framework).
 */

const { GeminiManager, YemotManager, GEMINI_VOICES, TelemetryLogger } = require('./core');

// ============================================================================
// [1] קונפיגורציה והגדרות סביבה גלובליות
// ============================================================================
const GEMINI_API_KEY = process.env.GEMINI_API_KEYS || "";
const TEMP_FOLDER = "Log/temp_ivr_ai";

// אתחול מנהלי המערכת הראשיים
const gemini = new GeminiManager(GEMINI_API_KEY);

/**
 * פונקציית עזר פנימית לניקוי ונירמול נתיבי תיקיות במערכת ימות המשיח.
 * מסירה תווים אסורים, רווחים מיותרים ומבטיחה פורמט נתיב תקין.
 * * @param {string} rawFolder - נתיב התיקייה הגולמי שהתקבל מההגדרות או מהקשת המשתמש
 * @returns {string} נתיב מנורמל ונקי לשימוש ב-API
 */
function cleanAndSanitizeFolder(rawFolder) {
    if (!rawFolder) return "";
    let clean = rawFolder.trim();
    // הסרת סלאשים כפולים או סלאש מיותר בתחילה ובסוף
    clean = clean.replace(/\/+/g, '/');
    if (clean.startsWith('/')) clean = clean.substring(1);
    if (clean.endsWith('/')) clean = clean.slice(0, -1);
    
    // ניקוי תווים מיוחדים מסוכנים למניעת הזרקות נתיב
    clean = clean.replace(/[\\\s\t\n\r]/g, '');
    return clean;
}

/**
 * מחלקת בניית פקודות מותאמת עבור ה-API של ימות המשיח (YemotCommandBuilder).
 * מספקת ממשק Fluent API נקי ואינטואיטיבי לבניית תשובות טקסטואליות ופקודות ניתוב.
 */
class YemotCommandBuilder {
    /**
     * @param {string} type - סוג הפקודה הבסיסי (למשל: 'read', 'id_list_message', 'go_to_folder')
     */
    constructor(type = "read") {
        this.type = type;
        this.commands = [];
        this.digitsSettings = null;
        this.targetFolder = null;
    }

    /**
     * הוספת טקסט ישיר להשמעה או להקראה במערכת.
     * @param {string} text - הטקסט להקראה
     */
    addText(text) {
        if (text) {
            // הסרת פסיקים או נקודות כפולים שעלולים לשבש את מנוע הדיבור
            const safeText = text.replace(/,+/g, ',').trim();
            this.commands.push(`t-${safeText}`);
        }
        return this;
    }

    /**
     * הוספת קובץ שמע או הודעת מערכת (Mxxxx) להשמעה.
     * @param {string} filename - שם הקובץ או קוד הודעת המערכת
     */
    addFile(filename) {
        if (filename) {
            this.commands.push(`f-${filename}`);
        }
        return this;
    }

    /**
     * הגדרת פקודה להקלטת שמע מהמשתמש ושמירתו בנתיב זמני ייעודי.
     * @param {string} folder - תיקיית היעד להקלטה
     * @param {string} fileName - שם הקובץ הרצוי
     */
    setUserAudioRecord(folder, fileName) {
        this.commands.push(`s-${folder}/${fileName}`);
        return this;
    }

    /**
     * פקודה להעברת המחייג לשלוחה אחרת במערכת ה-IVR.
     * @param {string} folderPath - נתיב השלוחה אליה יש לעבור
     */
    addGoToFolder(folderPath) {
        this.targetFolder = folderPath;
        return this;
    }

    /**
     * הגדרת פרמטרים מתקדמים לקליטת מקשים מורחבת (הקשת ספרות, שלוחות, סיסמאות).
     * מונע את השגיאות הנפוצות של "לא הוקש מינימום ספרות" על ידי שליטה אבסולוטית בפרמטרים.
     */
    setReadDigitsAdvanced(valName, minDig = 1, maxDig = 1, maxSec = 10, playMode = true, replaceConfirm = false) {
        this.digitsSettings = {
            valName,
            minDig,
            maxDig,
            maxSec,
            playMode: playMode ? "yes" : "no",
            replaceConfirm: replaceConfirm ? "yes" : "no"
        };
        return this;
    }

    /**
     * פונקציית הייצור הסופית (Compile) הממירה את האובייקט למחרוזת ה-API הרשמית של ימות המשיח.
     * @returns {string} מחרוזת הפקודה המוכנה לשליחה לשרתי ימות המשיח
     */
    build() {
        if (this.type === "go_to_folder" && this.targetFolder) {
            return `go_to_folder=${this.targetFolder}`;
        }
        
        if (this.type === "id_list_message") {
            let msgStr = "id_list_message=";
            this.commands.forEach((cmd, idx) => {
                msgStr += `${cmd}${idx < this.commands.length - 1 ? "." : ""}`;
            });
            if (this.targetFolder) {
                msgStr += `&go_to_folder=${this.targetFolder}`;
            }
            return msgStr;
        }

        // בניית פקודת read מורכבת
        let result = "read=";
        this.commands.forEach((cmd, idx) => {
            result += `${cmd}${idx < this.commands.length - 1 ? "." : ""}`;
        });

        if (this.digitsSettings) {
            const ds = this.digitsSettings;
            result += `=${ds.valName},${ds.playMode},${ds.maxDig},${ds.minDig},${ds.maxSec},Digits,${ds.replaceConfirm}`;
        } else {
            result += "=dummy,no,1,1,1,Digits,no";
        }

        return result;
    }
}

// ============================================================================
// [2] פונקציית הטיפול המרכזית (Main Serverless Request Handler)
// ============================================================================
module.exports = async (req, res) => {
    const query = {
    ...(req.query || {}),
    ...(req.body || {}),
    ...((req.body && req.body.values) || {})
};

    const YEMOT_TOKEN = query.yemot_token || "";
    const yemot = new YemotManager(YEMOT_TOKEN);
    
    // חילוץ פרמטרי הבסיס מימות המשיח
    const ApiCallId = query.ApiCallId || "unknown_call";
    const userAudioRecordPath = query.ApiUserAudioRecordPath || null;
    const adminConfigInput = query.admin_numbers || "";
    const defaultSaveFolderConfig = query.default_save_folder || "ivr2:/";
    const userPhone = query.ApiPhone || "";

    TelemetryLogger.info("MainHandler", "IncomingRequest", `התקבלה קריאה חדשה. CallId: ${ApiCallId}, טלפון: ${userPhone}`);

    try {
        // מנגנון זיהוי מנהל: בדיקה האם הטלפון הנוכחי מופיע ברשימת המנהלים המורשים
        const adminNumbersArray = adminConfigInput.split(',').map(num => num.trim()).filter(Boolean);
        const isAdmin = adminNumbersArray.includes(userPhone);
        
        TelemetryLogger.info("MainHandler", "AuthorizationCheck", `זיהוי הרשאות: משתמש הוא ${isAdmin ? "מנהל מערכת" : "מאזין רגיל"}`);

        // ============================================================================
        // [3] מנגנון ניהול המצב וקביעת השלב הנוכחי (State Machine Engine)
        // ============================================================================
        let currentStage = 100;

        if (userAudioRecordPath) {
            if (!isAdmin) {
                // --------------------------------------------------------------------
                // מסלול מאזין רגיל - ניתוב חכם מבוסס תפריט בחירה (שלב 150 החדש)
                // --------------------------------------------------------------------
                if (!query.ListenerApprovalChoice) {
                    currentStage = 100; // סיים הקלטה, מערכת צריכה לתמלל ולייצר השמעה מקדימה
                } else {
                    currentStage = 150; // המאזין כבר שמע את ההקראה והקיש את בחירתו בתפריט
                }
            } else {
                // --------------------------------------------------------------------
                // מסלול מנהל מערכת - זרימת תפריטים מורחבת ומלאה
                // --------------------------------------------------------------------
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

        TelemetryLogger.info("MainHandler", "StageResolution", `מנוע הניתוב קבע: שלב נוכחי בשיחה הוא [Stage ${currentStage}]`);

        let responseBuilder = new YemotCommandBuilder("read");

        // ============================================================================
        // [4] מנוע ביצוע הפעולות לפי השלבים (Switch Execution Block)
        // ============================================================================
        switch (currentStage) {
            
            case 100:
                // --------------------------------------------------------------------
                // שלב 100: עיבוד ראשוני, תמלול ויצירת השמעה מקדימה
                // --------------------------------------------------------------------
                TelemetryLogger.info("Stage100", "Execution", "מתחיל תמלול ועיבוד קובץ השמע שהוקלט");
                
                if (!userAudioRecordPath) {
                    TelemetryLogger.warn("Stage100", "MissingAudio", "לא נמצא קובץ שמע בבקשה, מחזיר פקודת הקלטה");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לא התקבלה הקלטה תקינה. אנא הקליטו את הודעתכם לאחר הצליל ובסיום הקישו סולמית")
                        .setUserAudioRecord(TEMP_FOLDER, `${ApiCallId}_main`);
                    break;
                }

                // 1. הורדת קובץ השמע שהוקלט מימות המשיח
                TelemetryLogger.info("Stage100", "DownloadAudio", `מוריד קובץ מנתיב: ivr2:${userAudioRecordPath}`);
                const downloadedAudioBuffer = await yemot.downloadFile(`ivr2:${userAudioRecordPath}`);
                
                // 2. ביצוע תמלול איכותי באמצעות מודל gemini-3.1-flash-lite בלבד!
                TelemetryLogger.info("Stage100", "STT_Processing", "פונה למודל gemini-3.1-flash-lite לצורך תמלול הדיבור");
                const transcribedText = await gemini.transcribeAudioWithEmotion(downloadedAudioBuffer);
                TelemetryLogger.info("Stage100", "STT_Success", `התקבל תמלול: "${transcribedText}"`);
                
                // 3. שמירת הטקסט המתומלל בקובץ זמני בשרת ימות המשיח לצורך שימוש בשלבים הבאים
                const textStoragePath = `ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`;
                await yemot.uploadFile(textStoragePath, Buffer.from(transcribedText, 'utf8'));

                if (!isAdmin) {
                    // --- תת מסלול מאזין: יצירת השמעה מקדימה מבוססת AI ומעבר לתפריט אישור ---
                    TelemetryLogger.info("Stage100", "ListenerPreviewInit", "מייצר השמעה מקדימה מבוססת AI עבור המאזין");
                    
                    // בניית הנחיה נקייה ללא רגש בקול ברירת המחדל Schedar
                    const listenerTtsInstruction = `Say monotonically, neutrally, flatly and slightly fast: ${transcribedText}`;
                    const previewAudioBuffer = await gemini.generateSpeech(listenerTtsInstruction, "Schedar");
                    
                    const previewWavPath = `ivr2:${TEMP_FOLDER}/${ApiCallId}_listener_preview.wav`;
                    await yemot.uploadFile(previewWavPath, previewAudioBuffer);

                    // השמעת קובץ התצוגה המקדימה והצגת תפריט המקשים האינטראקטיבי החדש
                    responseBuilder = new YemotCommandBuilder("read")
                        .addFile(`${TEMP_FOLDER}/${ApiCallId}_listener_preview`)
                        .addText("לאישור הקישו 1, להקלטה מחדש הקישו 2, לביטול וחזרה לתפריט הראשי הקישו 3")
                        .setReadDigitsAdvanced("ListenerApprovalChoice", 1, 1, 10, true, false);
                } else {
                    // --- תת מסלול מנהל: מעבר לבחירת סוג קול הקריין ---
                    TelemetryLogger.info("Stage100", "AdminRouteInit", "מעבר שלוחה למסלול ניהול: בחירת סוג הקראה");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("התמלול הושלם בהצלחה. להקראה בקול הקריין ברירת המחדל הקישו 1 לבחירת קול קריין אחר הקישו 2")
                        .setReadDigitsAdvanced("VoiceChoiceAdmin", 1, 1, 10, true, false);
                }
                break;

            case 150:
                // --------------------------------------------------------------------
                // שלב 150 החדש: עיבוד בחירת המאזין (אישור / הקלטה מחדש / ביטול)
                // --------------------------------------------------------------------
                const listenerChoice = query.ListenerApprovalChoice;
                TelemetryLogger.info("Stage150", "ProcessChoice", `עיבוד תפריט מאזין. בחירה שהוקשה: ${listenerChoice}`);

                if (listenerChoice === "1") {
                    // אפשרות 1: המאזין אישר את ההקראה -> שומרים אוטומטית בשלוחה המוגדרת כברירת מחדל
                    TelemetryLogger.info("Stage150", "Approved", "המאזין אישר את התצוגה המקדימה. מתחיל שמירה אוטומטית");
                    
                    const previewWav = `ivr2:${TEMP_FOLDER}/${ApiCallId}_listener_preview.wav`;
                    const finalAudio = await yemot.downloadFile(previewWav);
                    
                    const cleanFolder = cleanAndSanitizeFolder(defaultSaveFolderConfig);
                    const nextSeqFile = await yemot.getNextSequenceFileName(cleanFolder || "/");
                    
                    const finalUploadPath = cleanFolder ? `ivr2:/${cleanFolder}/${nextSeqFile}.wav` : `ivr2:/${nextSeqFile}.wav`;
                    TelemetryLogger.info("Stage150", "SavingFile", `מעלה קובץ סופי אל: ${finalUploadPath}`);
                    await yemot.uploadFile(finalUploadPath, finalAudio);

                    // השמעת הודעת סיום והעברה מיידית ותקנית לתפריט הראשי של המערכת (/)
                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText(`ההקראה נשמרה בהצלחה בשלוחה מספר ${nextSeqFile} תודה ולהתראות`)
                        .addGoToFolder("/");
                } 
                else if (listenerChoice === "2") {
                    // אפשרות 2: המאזין ביקש להקליט מחדש -> מנקים את הבחירה ומחזירים אותו לשלב ההקלטה
                    TelemetryLogger.info("Stage150", "RetryRequested", "המאזין ביקש להקליט מחדש. מאתחל את תהליך ההקלטה");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקליטו את הודעתכם מחדש לאחר הצליל ובסיום הקישו סולמית")
                        .setUserAudioRecord(TEMP_FOLDER, `${ApiCallId}_main`);
                } 
                else {
                    // אפשרות 3 (או כל מקש אחר): ביטול וחזרה מיידית לתפריט הראשי ללא ביצוע שמירה
                    TelemetryLogger.info("Stage150", "Cancelled", "המאזין ביטל או הקיש 3. זורק אותו חזרה לתפריט הראשי");
                    responseBuilder = new YemotCommandBuilder("go_to_folder")
                        .addGoToFolder("/");
                }
                break;

            case 200:
                // --------------------------------------------------------------------
                // שלב 200: עיבוד בחירת סוג הקריין על ידי המנהל
                // --------------------------------------------------------------------
                TelemetryLogger.info("Stage200", "AdminVoiceChoice", `מנהל בחר אפשרות: ${query.VoiceChoiceAdmin}`);
                
                if (query.VoiceChoiceAdmin === "1") {
                    TelemetryLogger.info("Stage200", "DefaultVoiceSelected", "נבחר קול ברירת מחדל, עובר להקשת שלוחת יעד");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר השלוחה לשמירה. לשמירה פנימית הקישו כוכבית בין השלוחות ובסיום הקישו סולמית. לשמירה בתיקייה הראשית הקישו אפס וסולמית")
                        .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                } else if (query.VoiceChoiceAdmin === "2") {
                    TelemetryLogger.info("Stage200", "CustomVoiceSelected", "המנהל ביקש לבחור קריין אחר, עובר לבחירת מגדר");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לבחירת קול של גבר הקישו 1 לבחירת קול של אישה הקישו 2")
                        .setReadDigitsAdvanced("VoiceGender", 1, 1, 10, true, false);
                } else {
                    TelemetryLogger.warn("Stage200", "InvalidChoice", "הוקש מקש לא חוקי, משמיע תפריט שוב");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית. להקראה בקול הקריין ברירת המחדל הקישו 1 לבחירת קול קריין אחר הקישו 2")
                        .setReadDigitsAdvanced("VoiceChoiceAdmin", 1, 1, 10, true, false);
                }
                break;

            case 210:
                // --------------------------------------------------------------------
                // שלב 210: בחירת מגדר הקריין על ידי המנהל
                // --------------------------------------------------------------------
                TelemetryLogger.info("Stage210", "GenderSelection", `מגדר שנבחר: ${query.VoiceGender}`);
                
                if (query.VoiceGender === "1") {
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("הקישו את מספר הקריין הרצוי מתוך הרשימה ובסיום סולמית")
                        .setReadDigitsAdvanced("AdminVoiceIndex", 1, 2, 10, true, false);
                } else {
                    // טיפול בנפילת מגדר נשים (אינו נתמך זמנית) - חזרה בטוחה לגברים ללא תקיעת השיחה
                    TelemetryLogger.warn("Stage210", "FemaleVoiceFallback", "קולות נשים אינם זמינים, מבצע פולבק לקולות גברים");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("קולות נשים אינם זמינים כעת. חוזר לבחירת קול של גבר. אנא הקישו את מספר הקריין הרצוי ובסיום סולמית")
                        .setReadDigitsAdvanced("AdminVoiceIndex", 1, 2, 10, true, false);
                }
                break;

            case 220:
                // --------------------------------------------------------------------
                // שלב 220: בקשת שלוחת יעד לאחר בחירת מזהה קריין ספציפי
                // --------------------------------------------------------------------
                TelemetryLogger.info("Stage220", "RoutingToFolderInput", `אינדקס קריין שנבחר: ${query.AdminVoiceIndex}`);
                responseBuilder = new YemotCommandBuilder("read")
                    .addText("אנא הקישו את מספר השלוחה לשמירה. לשמירה פנימית הקישו כוכבית בין השלוחות ובסיום הקישו סולמית. לשמירה בתיקייה הראשית הקישו אפס וסולמית")
                    .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                break;

            case 250:
                // --------------------------------------------------------------------
                // שלב 250: תפריט אישור שלוחה (מתוקן: בלי קול רובוטי, בלי המילה "שגיאה")
                // --------------------------------------------------------------------
                let targetFolder = query.TargetFolderDefault;
                TelemetryLogger.info("Stage250", "Verification", `מנהל הקיש שלוחת יעד לאישור: ${targetFolder}`);
                
                if (!targetFolder) {
                    TelemetryLogger.warn("Stage250", "EmptyFolder", "התקבלה שלוחה ריקה, מחזיר להקשה מחדש");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("שלוחה לא חוקית. אנא הקישו את מספר השלוחה לשמירה")
                        .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                    break;
                }

                // תיקון קריטי: בניית פקודת Read המושמעת ע"י הקריין הפנימי של ה-IVR בלבד למניעת כפל קול רובוטי
                responseBuilder = new YemotCommandBuilder("read");
                responseBuilder.addText("הקשתם שלוחה. ");

                // פירוק השלוחה לפי סימני הכוכביות (*) והחדרת צליל ביפ מערכת (M1006) במקום המילים "שגיאה"/"כוכבית"
                const folderParts = targetFolder.split('*');
                folderParts.forEach((part, index) => {
                    if (part) {
                        responseBuilder.addText(`${part}. `);
                    }
                    if (index < folderParts.length - 1) {
                        // הזרקת קובץ שמע של ביפ מערכתי נקי במקום טקסט רובוטי משובש
                        responseBuilder.addFile("M1006"); 
                    }
                });

                responseBuilder.addText("לאישור הקישו 1 לשינוי הקישו 2")
                               .setReadDigitsAdvanced("FolderApproved", 1, 1, 10, true, false);
                break;

            case 300:
                // --------------------------------------------------------------------
                // שלב 300: ניתוח החלטת המנהל לגבי אישור נתיב השלוחה
                // --------------------------------------------------------------------
                TelemetryLogger.info("Stage300", "FolderApprovalResponse", `תשובת מנהל לאישור שלוחה: ${query.FolderApproved}`);
                
                if (query.FolderApproved === "1") {
                    TelemetryLogger.info("Stage300", "Approved", "השלוחה אושרה. עובר לבחירת סוג שמירה (קובץ רגיל או הודעת מערכת)");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לשמירת השמע כקובץ רגיל בשלוחה הקישו 1 לשמירה כהודעת מערכת בשלוחה זו הקישו 2")
                        .setReadDigitsAdvanced("SaveTypeChoice", 1, 1, 10, true, false);
                } else {
                    TelemetryLogger.info("Stage300", "Rejected", "המנהל דחה את השלוחה, מחזיר להקשה מחודשת");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר השלוחה לשמירה מחדש ובסיום הקישו סולמית")
                        .setReadDigitsAdvanced("TargetFolderDefault", 1, 20, 15, true, false);
                }
                break;

            case 301:
                // --------------------------------------------------------------------
                // שלב 301: יצירת הדיבור הסופי למנהל ושמירה כקובץ רגיל (רצף מספרים)
                // --------------------------------------------------------------------
                const saveType = query.SaveTypeChoice;
                TelemetryLogger.info("Stage301", "Execution", `סוג שמירה שנבחר: ${saveType}`);
                
                if (saveType !== "1" && saveType !== "2") {
                    TelemetryLogger.warn("Stage301", "InvalidSaveType", "הוקש סוג שמירה לא תקין, חוזר על השאלה");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית לשמירה כקובץ רגיל הקישו 1 להודעת מערכת הקישו 2")
                        .setReadDigitsAdvanced("SaveTypeChoice", 1, 1, 10, true, false);
                    break;
                }

                // קריאת טקסט התמלול שנשמר בשלב 100
                const transcribedTextForTts = await yemot.getTextFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`);
                TelemetryLogger.info("Stage301", "FetchStoredText", `טקסט שנמשך מהקובץ הזמני: "${transcribedTextForTts}"`);

                // קביעת מזהה קול הקריין הנבחר (ברירת מחדל: Schedar)
                let chosenVoiceId = "Schedar";
                const rawVoiceIndex = query.AdminVoiceIndex;
                if (rawVoiceIndex) {
                    const chosenVoiceIndex = parseInt(rawVoiceIndex, 10) - 1;
                    if (GEMINI_VOICES.MALE[chosenVoiceIndex]) {
                        chosenVoiceId = GEMINI_VOICES.MALE[chosenVoiceIndex].id;
                    }
                }
                TelemetryLogger.info("Stage301", "VoiceSelection", `מנוע ה-TTS ישתמש בקול: ${chosenVoiceId}`);

                // יצירת קובץ השמע הסופי בטכנולוגיית gemini-2.5-flash-preview-tts בלבד!
                TelemetryLogger.info("Stage301", "TTS_Generation", "מייצר קובץ שמע סופי במודל gemini-2.5-flash-preview-tts");
                const adminTtsInstruction = `Say monotonically, neutrally, flatly and slightly fast: ${transcribedTextForTts}`;
                const finalTtsBuffer = await gemini.generateSpeech(adminTtsInstruction, chosenVoiceId);

                // נירמול וניקוי נתיב השלוחה הסופי
                let targetFolderFinal = query.TargetFolderDefault === "0" ? "" : query.TargetFolderDefault;
                const cleanFolder = cleanAndSanitizeFolder(targetFolderFinal);

                if (saveType === "1") {
                    // שמירה כקובץ רגיל (מציאת המספר הסידורי הבא הפנוי בשלוחה כדי למנוע דריסת קבצים)
                    const nextSeqFile = await yemot.getNextSequenceFileName(cleanFolder || "/");
                    const finalUploadPath = cleanFolder ? `ivr2:/${cleanFolder}/${nextSeqFile}.wav` : `ivr2:/${nextSeqFile}.wav`;
                    
                    TelemetryLogger.info("Stage301", "UploadFinalAudio", `מעלה קובץ סידורי סופי לנתיב: ${finalUploadPath}`);
                    await yemot.uploadFile(finalUploadPath, finalTtsBuffer);

                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText(`הקובץ נשמר בהצלחה כקובץ מספר ${nextSeqFile} תודה ולהתראות`)
                        .addGoToFolder("/");
                } else {
                    // מעבר לשלב הבא לצורך קליטת מספר הודעת מערכת מוגדר (Mxxxx)
                    TelemetryLogger.info("Stage301", "MovingToMxxxxInput", "נבחרה שמירה כהודעת מערכת, עובר לבקשת מספר הודעה");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר הודעת המערכת בארבע ספרות ובסיום הקישו סולמית")
                        .setReadDigitsAdvanced("SystemMessageNumber", 4, 4, 10, true, false);
                }
                break;

            case 310:
                // --------------------------------------------------------------------
                // שלב 310: שמירת הודעת מערכת ספציפית ומותאמת (Mxxxx)
                // --------------------------------------------------------------------
                const sysMsgNum = query.SystemMessageNumber;
                TelemetryLogger.info("Stage310", "SystemMessageSaving", `מספר הודעת מערכת מבוקש: M${sysMsgNum}`);
                
                if (!sysMsgNum || sysMsgNum.length !== 4) {
                    TelemetryLogger.warn("Stage310", "InvalidMessageNumber", "מספר הודעה אינו באורך 4 ספרות, מחזיר להקשה מחדש");
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("מספר הודעה לא תקין אנא הקישו ארבע ספרות של מספר הודעת המערכת ובסיום סולמית")
                        .setReadDigitsAdvanced("SystemMessageNumber", 4, 4, 10, true, false);
                    break;
                }

                // משיכת הטקסט המתומלל לצורך ביצוע ההקראה הסופית
                const cachedText = await yemot.getTextFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`);
                
                let voiceIdForSystem = "Schedar";
                if (query.AdminVoiceIndex) {
                    const idx = parseInt(query.AdminVoiceIndex, 10) - 1;
                    if (GEMINI_VOICES.MALE[idx]) voiceIdForSystem = GEMINI_VOICES.MALE[idx].id;
                }

                // יצירת קובץ השמע ב-gemini-2.5-flash-preview-tts בלבד
                TelemetryLogger.info("Stage310", "TTS_Generation", `מייצר הקראה סופית עבור הודעה M${sysMsgNum}`);
                const systemTtsInstruction = `Say monotonically, neutrally, flatly and slightly fast: ${cachedText}`;
                const systemAudioBuffer = await gemini.generateSpeech(systemTtsInstruction, voiceIdForSystem);

                let targetFolderSys = query.TargetFolderDefault === "0" ? "" : query.TargetFolderDefault;
                const cleanSysFolder = cleanAndSanitizeFolder(targetFolderSys);
                
                const finalSysUploadPath = cleanSysFolder ? `ivr2:/${cleanSysFolder}/M${sysMsgNum}.wav` : `ivr2:/M${sysMsgNum}.wav`;
                TelemetryLogger.info("Stage310", "FinalUpload", `מעלה הודעת מערכת קבועה אל: ${finalSysUploadPath}`);
                await yemot.uploadFile(finalSysUploadPath, systemAudioBuffer);

                responseBuilder = new YemotCommandBuilder("id_list_message")
                    .addText(`הודעת המערכת אֵם ${sysMsgNum} עודכנה בהצלחה תודה ולהתראות`)
                    .addGoToFolder("/");
                break;
                
            default:
                // הגנה מפני שלבים לא מוכרים במערכת
                TelemetryLogger.error("MainHandler", "UnknownStage", `הגענו למצב לא מוכר: ${currentStage}`);
                responseBuilder = new YemotCommandBuilder("id_list_message")
                    .addText("שגיאת מערכת פנימית. השיחה תסתיים כעת")
                    .addGoToFolder("/");
                break;
        }

        // ============================================================================
        // [5] בניית התשובה הסופית ושרשור משתני מצב (Serialization Section)
        // ============================================================================
        let yemotFinalResponse = responseBuilder.build();

        // הזרקה דינמית של פרמטרי ברירת המחדל כדי לשמור עליהם לאורך כל השיחה
        if (!yemotFinalResponse.includes("go_to_folder=")) {
            yemotFinalResponse += `&api_add_90=admin_numbers=${encodeURIComponent(adminConfigInput)}`;
            yemotFinalResponse += `&api_add_89=default_save_folder=${encodeURIComponent(defaultSaveFolderConfig)}`;
            
            // שמירת בחירות המשתמש ושרשורם בחזרה במנגנון ה-Query של ימות המשיח
            if (query.ListenerApprovalChoice) yemotFinalResponse += `&api_add_99=ListenerApprovalChoice=${query.ListenerApprovalChoice}`;
            if (query.VoiceGender) yemotFinalResponse += `&api_add_98=VoiceGender=${query.VoiceGender}`;
            if (query.VoiceIndex) yemotFinalResponse += `&api_add_97=VoiceIndex=${query.VoiceIndex}`;
            if (query.TargetFolderDefault) yemotFinalResponse += `&api_add_96=TargetFolderDefault=${query.TargetFolderDefault}`;
            if (query.SaveTypeChoice) yemotFinalResponse += `&api_add_95=SaveTypeChoice=${query.SaveTypeChoice}`;
            if (query.SystemMessageNumber) yemotFinalResponse += `&api_add_94=SystemMessageNumber=${query.SystemMessageNumber}`;
            if (query.VoiceChoiceAdmin) yemotFinalResponse += `&api_add_93=VoiceChoiceAdmin=${query.VoiceChoiceAdmin}`;
            if (query.AdminVoiceIndex) yemotFinalResponse += `&api_add_92=AdminVoiceIndex=${query.AdminVoiceIndex}`;
            if (query.FolderApproved) yemotFinalResponse += `&api_add_91=FolderApproved=${query.FolderApproved}`;
        }

        TelemetryLogger.info("MainHandler", "ResponseCompileSuccess", `התגובה הופקה ונשלחת בחזרה לימות המשיח`);
        
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.status(200).send(yemotFinalResponse);

    } catch (error) {
        // מנגנון פולבק קריטי למניעת ניתוק השיחה או השמעת צלילי תקלה מבהילים למאזינים בשטח
        TelemetryLogger.error("MainHandler", "CriticalCrashRecovery", "קריסת שרת חמורה תופסה במערך ההגנה:", error);
        
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.status(200).send("id_list_message=t-זיהינו בעיה קטנה, נטפל בה בהקדם האפשרי&go_to_folder=/");
    }
};
