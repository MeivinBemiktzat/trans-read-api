/**
 * @file api/index.js
 * @version 19.0.0 (Ultimate Enterprise Edition)
 * @description מודול IVR חכם המחבר את מערכת הטלפוניה של "ימות המשיח" למודלי ה-AI של גוגל (Gemini).
 * 
 * 1. סידור מדויק של פרמטרי פקודת Read כדי למנוע את שגיאת "לא הקשתם מינימום".
 * 2. הסרה מוחלטת של "לאישור הקישו 1" על ידי הזנת "No" בפרמטר השביעי (PlaybackType).
 * 3. תפריט הקלטה מקורי של ימות (1 שמיעה, 2 אישור) הוחזר לפעולה.
 * 4. AI מזהה טון מההקלטה. אין יותר תפריט בחירת סגנון ארוך.
 */

const { GeminiManager, YemotManager, GEMINI_VOICES, TelemetryLogger } = require('./core');

// ============================================================================
// הגדרות סביבה גלובליות
// ============================================================================
const GEMINI_API_KEYS = process.env.GEMINI_API_KEYS 
    ? process.env.GEMINI_API_KEYS.split(',') 
    :[ "YOUR_DEFAULT_API_KEY_HERE" ];

const gemini = new GeminiManager(GEMINI_API_KEYS);
const TEMP_FOLDER = "/Temp_Gemini_App"; 

// ============================================================================
// מנוע אובייקט-אוריינטד להרכבת תגובות לתקן המחמיר של ימות המשיח
// ============================================================================
class YemotCommandBuilder {
    constructor(action) {
        this.action = action; 
        this.contentBlocks =[]; 
        this.params =[]; 
        this.nextState = {}; 
        this.goToFolder = null; 
    }

    cleanYemotText(text) {
        if (!text) return "";
        // מחיקת כל תווים בעייתיים (נקודות, פסיקים) שעלולים לשבור את תחביר המחרוזות
        return text.toString().replace(/[.,-]/g, " ").replace(/\s+/g, " ").trim();
    }

    addText(text) {
        const cleanStr = this.cleanYemotText(text);
        if (cleanStr.length > 0) {
            this.contentBlocks.push(`t-${cleanStr}`);
        }
        return this;
    }

    addFile(filePath) {
        if (filePath) {
            this.contentBlocks.push(`f-${filePath}`);
        }
        return this;
    }

    /**
     * פונקציה חכמה למניעת בקשות אישור וטיפול בשגיאות מינימום/מקסימום.
     * מבוסס על מבנה מדויק של 9 פרמטרים.
     * 1:שם, 2:שימוש בקיים(no), 3:סוג(Digits), 4:מקסימום, 5:מינימום, 6:זמן, 7:הקראה(No), 8:חסימת כוכבית, 9:חסימת אפס.
     */
    setReadDigitsAdvanced(varName, maxDigits, minDigits, timeout, disableConfirmation = true, blockAsterisk = true, allowZero = false) {
        const playType = disableConfirmation ? "No" : "Digits"; // No (n גדולה, o קטנה) מבטל "הקשת X"
        const blockStar = blockAsterisk ? "yes" : "no";
        const blockZero = allowZero ? "no" : "yes"; // אם allowZero הוא true, נגיד no לחסימה

        this.params =[
            varName,               // 1. משתנה
            "no",                  // 2. שימוש בקיים
            "Digits",              // 3. סוג
            maxDigits.toString(),  // 4. מקסימום 
            minDigits.toString(),  // 5. מינימום
            timeout.toString(),    // 6. זמן המתנה
            playType,              // 7. צורת השמעה (No) מונע "לאישור הקישו 1"
            blockStar,             // 8. חסימת כוכבית
            blockZero              // 9. חסימת אפס
        ];
        return this;
    }

    /**
     * הגדרת קלט הקלטה (Record). מפעיל את התפריט הרשמי של ימות המשיח.
     */
    setRecordInput(varName, folder, fileName) {
        // פרמטר 6 הוא "no" כדי שלא יאשר אוטומטית ויפעיל את התפריט המלא
        this.params =[
            varName,   // 1. משתנה 
            "no",      // 2. להשתמש בקיים
            "record",  // 3. סוג קלט
            folder,    // 4. תיקיית יעד בימות
            fileName,  // 5. שם קובץ
            "no",      // 6. הפעלת התפריט המלא של ימות (לשמיעה 1, אישור 2...)
            "yes",     // 7. שמירה בניתוק
            "no"       // 8. לא לשרשר
        ];
        return this;
    }

    addState(key, value) {
        this.nextState[key] = value;
        return this;
    }

    addGoToFolder(folderPath = "/") {
        this.goToFolder = folderPath;
        return this;
    }

    build() {
        let res = "";
        const textPart = this.contentBlocks.join('.');

        if (this.action === "read" && this.params.length > 0) {
            res = `read=${textPart}=${this.params.join(',')}`;
        } else if (this.action === "id_list_message") {
            res = `id_list_message=${textPart}`;
        } else if (this.action === "go_to_folder") {
            res = `go_to_folder=${this.goToFolder || "/"}`;
        } else {
            res = `${this.action}=${textPart}`;
        }

        let index = 0;
        let apiAddStr = "";
        for (const [key, value] of Object.entries(this.nextState)) {
            apiAddStr += `&api_add_${index}=${key}=${encodeURIComponent(value)}`;
            index++;
        }

        res += apiAddStr;

        if (this.goToFolder && this.action !== "go_to_folder" && this.action !== "read") {
            res += `&go_to_folder=${this.goToFolder}`;
        }

        return res;
    }
}

// ============================================================================
// פונקציות עזר 
// ============================================================================
function cleanAndSanitizeFolder(rawPath) {
    if (!rawPath || rawPath === "0") return ""; 
    return rawPath.replace(/\*/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, '');
}

function cleanupEmptyQueryVariables(query) {
    const keys =["UserAudioRecord", "VoiceGender", "VoiceIndex", "TargetFolderDefault", "TargetFolderCopy", "SetDefaultChoice", "WantCopySave"];
    for (const key of keys) {
        if (query[key] === "") delete query[key];
    }
}

// ============================================================================
// הליבה: Serverless Request Handler
// ============================================================================
module.exports = async (req, res) => {
    let yemotFinalResponse = "";
    
    try {
        const query = req.method === 'POST' ? { ...req.query, ...req.body } : req.query || {};
        
        // הגנת ניתוק - מונע שידור בחזרה לימות המשיח במקרה של טורק-טלפון
        if (query.hangup === "yes") {
            TelemetryLogger.info("MainHandler", "Hangup", `המאזין ניתק את השיחה. עוצר הליכים. (CallID: ${query.ApiCallId})`);
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            return res.status(200).send("");
        }

        const YEMOT_TOKEN = query.yemot_token || process.env.YEMOT_TOKEN;
        if (!YEMOT_TOKEN) {
            TelemetryLogger.error("MainHandler", "Auth", "נדחתה גישה: חסר טוקן YEMOT_TOKEN בהגדרות השלוחה.");
            return res.status(200).send("id_list_message=t-תקלה במערכת חסר מפתח הגדרה&hangup=yes");
        }

        const yemot = new YemotManager(YEMOT_TOKEN);
        const ApiPhone = query.ApiPhone || "UnknownPhone";
        const ApiCallId = query.ApiCallId || "UnknownCallId";

        cleanupEmptyQueryVariables(query);
        
        // --- ניהול שלבים (State Machine) מעודכן עם תמיכה בהודעות מערכת ---
let state = 0;
if (query.SetDefaultChoice !== undefined) state = 5;
else if (query.TargetFolderCopy !== undefined) state = 55;
else if (query.WantCopySave !== undefined) state = 4;
if (query.SystemMessageNumber !== undefined) state = 302; // שלב שמירת הודעת מערכת סופית
else if (query.SaveTypeChoice !== undefined) state = 301;  // שלב ניתוב לפי סוג שמירה
else if (query.TargetFolderDefault !== undefined) state = 3;
else if (query.VoiceIndex !== undefined) state = 2;
else if (query.VoiceGender !== undefined) state = 1;
else if (query.UserAudioRecord !== undefined) state = 100;

        TelemetryLogger.info("FlowController", "StateDetection", `שלב מזוהה: ${state}`);
        let responseBuilder = null;

        switch (state) {
            
            case 0:
                // ====================================================================
                // שלב 0: פתיח המערכת ובקשת הקלטה.
                // ====================================================================
                responseBuilder = new YemotCommandBuilder("read")
                    .addText("ברוכים הבאים למחולל ההקראות החכם של ג'מיני")
                    .addText("הקליטו את הטקסט שברצונכם להקריא ולאחר מכן הקישו סולמית")
                    .setRecordInput("UserAudioRecord", TEMP_FOLDER, `${ApiCallId}_main`);
                break;

            case 100:
                // ====================================================================
                // שלב 1: STT חכם (עם ניתוח טון) ומעבר לבחירת גבר/אישה (ספרה 1 בלבד)
                // הלקוח מקיש 1 או 2 וטס הלאה בלי אישור.
                // ====================================================================
                const mainRecordPath = `${TEMP_FOLDER}/${ApiCallId}_main.wav`;
                const mainAudioBuffer = await yemot.downloadFile(`ivr2:${mainRecordPath}`);
                
                // ההקלטה מתומללת ע"י ה-AI שמבין את הטון בעצמו!
                const transcribedTextWithEmotion = await gemini.transcribeAudioWithEmotion(mainAudioBuffer);
                TelemetryLogger.info("MainHandler", "STT", `תומלל בהצלחה: ${transcribedTextWithEmotion}`);

                if (!transcribedTextWithEmotion || transcribedTextWithEmotion.length < 2) {
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("לא הצלחנו להבין את ההקלטה אנא דברו ברור יותר ונסו שוב")
                        .setRecordInput("UserAudioRecord", TEMP_FOLDER, `${ApiCallId}_main`);
                    break;
                }

                // שמירת הטקסט בקובץ (כולל ההוראות בסוגריים) כדי לשלוף בשלב ה-TTS
                await yemot.uploadTextFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`, transcribedTextWithEmotion);

                responseBuilder = new YemotCommandBuilder("read")
                    .addText("הטקסט נותח ונקלט בהצלחה")
                    .addText("לבחירת קול קריין גברי הקישו 1 לבחירת קול קריינית נשית הקישו 2")
                    // מקסימום 1, מינימום 1, ללא אישור (AskNo מופעל אוטומטית), חוסם אפס (allowZero=false)
                    .setReadDigitsAdvanced("VoiceGender", 1, 1, 10, true, false, false); 
                break;

            case 1:
                // ====================================================================
                // שלב 2: תפריט הקולות הייעודי (15 קולות) - הקראת "אפס אחד"
                // ====================================================================
                if (query.VoiceGender !== "1" && query.VoiceGender !== "2") {
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית לבחירת קול גברי הקישו 1 לקול נשי הקישו 2")
                        .setReadDigitsAdvanced("VoiceGender", 1, 1, 10, true, false, false); 
                    break;
                }

                const isMale = query.VoiceGender === "1";
                const voices = isMale ? GEMINI_VOICES.MALE : GEMINI_VOICES.FEMALE;
                
                responseBuilder = new YemotCommandBuilder("read").addText("אנא בחרו את הקול הרצוי מתוך הרשימה הבאה");
                
                for (let i = 0; i < voices.length; i++) {
                    const num = i + 1;
                    const spokenNum = num < 10 ? `אפס ${num}` : `${num}`; // הקראת "אפס אחד"
                    responseBuilder.addText(`ל${voices[i].desc} הקישו ${spokenNum}`);
                }
                
                responseBuilder.addText("ובסיום הקישו סולמית");

                // מקסימום 2, מינימום 2. הלקוח מקיש "01" ועף הלאה!
                responseBuilder.setReadDigitsAdvanced("VoiceIndex", 2, 2, 15, true, false, false);
                break;

            case 2:
                // ====================================================================
                // שלב 3: הלקוח בחר קול - יצירת ה-TTS המיידי (הסגנון מוסק אוטומטית)
                // השרת חושב בשקט. ימות תנגן את ztomao בינתיים!
                // ====================================================================
                const voiceListCheck = query.VoiceGender === "1" ? GEMINI_VOICES.MALE : GEMINI_VOICES.FEMALE;
                let checkIdx = parseInt(query.VoiceIndex, 10) - 1;
                
                if (isNaN(checkIdx) || checkIdx < 0 || checkIdx >= voiceListCheck.length) {
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית אנא הקישו שוב את מספר הקול הרצוי מתוך הרשימה ובסיום סולמית")
                        .setReadDigitsAdvanced("VoiceIndex", 2, 2, 15, true, false, false);
                    break;
                }

                const selectedVoiceId = voiceListCheck[checkIdx].id;
                
                const mainTextForTTS = await yemot.getTextFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_text.txt`);
                
                // ה-AI מייצר את ההקראה! (WavEncoder מבטיח שהקובץ תקין לטלפון)
                const ttsBuffer = await gemini.generateTTS(mainTextForTTS, selectedVoiceId);
                
                const ttsTempPath = `ivr2:${TEMP_FOLDER}/${ApiCallId}_tts.wav`;
                await yemot.uploadFile(ttsTempPath, ttsBuffer);

                // ניתוב לשמירה
                const prefPath = `ivr2:/Preferences/${ApiPhone}.txt`;
                const defaultFolder = await yemot.getTextFile(prefPath);

                if (defaultFolder && defaultFolder.trim().length > 0) {
                    const folder = defaultFolder.trim();
                    const nextFileNum = await yemot.getNextSequenceFileName(folder);
                    const finalPath = `ivr2:/${folder}/${nextFileNum}.wav`;
                    
                    // שמירה אקטיבית ליעד המועדף
                    await yemot.uploadFile(finalPath, ttsBuffer);

                    responseBuilder = new YemotCommandBuilder("read")
                        .addFile(`${TEMP_FOLDER}/${ApiCallId}_tts`) 
                        .addText(`הקובץ הושמע ונשמר בהצלחה כקובץ מספר ${nextFileNum} בשלוחת ברירת המחדל שלכם`)
                        .addText("האם תרצו לשמור עותק במיקום נוסף לאישור הקישו 1 לביטול וחזרה הקישו 2")
                        // ספרה 1 בלבד, ללא אישור
                        .setReadDigitsAdvanced("WantCopySave", 1, 1, 10, true, false, false);
                } else {
                    responseBuilder = new YemotCommandBuilder("read")
    .addFile(`${TEMP_FOLDER}/${ApiCallId}_tts`)
    .addText("הקובץ הושמע בהצלחה כעת נעבור לשמירת הקובץ במערכת")
    .addText("נא הקישו את מספר השלוחה לשמירה למעבר בין שלוחות פנימיות הקישו כוכבית ובסיום הקישו סולמית")
    .addText("לשמירה בתיקייה הראשית הקישו אפס וסולמית");

// עקיפה ידנית ומדויקת של פרמטרי ימות המשיח למניעת שגיאת המינימום ותמיכה בכוכביות:
responseBuilder.params = [
    "TargetFolderDefault", // שם המשתנה שיחזור לשרת
    "no",                  // ללא הקלטה עצמית
    "Digits",              // סוג קלט ספרות (מאפשר לסולמית לסיים את השיחה!)
    "20",                  // מקסימום 20 תווים/ספרות
    "1",                   // מינימום ספרה אחת
    "15",                  // 15 שניות המתנה להקשה
    "No",                  // PlaybackType=No (מונע מהמערכת להגיד "לאישור הקישו 1")
    "no",                  // חסימת מקש כוכבית = no (כלומר: מאפשר ומקבל מקש כוכבית!)
    "no"                   // חסימת מקש סולמית = no (כלומר: מאפשר ומקבל מקש סולמית כסיום!)
];
                }
                break;


                case 3:
                // ====================================================================
                // שלב 3 מעודכן: קליטת השלוחה ומעבר לבחירת סוג השמירה (רגיל או הודעת מערכת)
                // ====================================================================
                let folderCheckInput = query.TargetFolderDefault;
                if (folderCheckInput === undefined) {
                    responseBuilder = new YemotCommandBuilder("go_to_folder").addGoToFolder("/");
                    break;
                }
                
                // מעבר לתפריט בחירה: 1 לקובץ רגיל, 2 להודעת מערכת
                responseBuilder = new YemotCommandBuilder("read")
                    .addText("לשמירת השמע כקובץ רגיל בשלוחה הקישו 1 לשמירה כהודעת מערכת בשלוחה זו הקישו 2")
                    .setReadDigitsAdvanced("SaveTypeChoice", 1, 1, 10, true, false, false);
                break;

            case 301:
                // ====================================================================
                // שלב 301: ניתוב לפי בחירת המשתמש
                // ====================================================================
                if (query.SaveTypeChoice === "1") {
                    // אם נבחר קובץ רגיל - ממשיכים לשלב 4 המקורי (שמירה רגילה)
                    // אנו מזריקים את משתנה המצב הבא ישירות ומדלגים בצורה יזומה לשלב שמירה
                    let targetFolder = query.TargetFolderDefault === "0" ? "" : query.TargetFolderDefault;
                    const cleanFolder = cleanAndSanitizeFolder(targetFolder);
                    const ttsForSave = await yemot.downloadFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_tts.wav`);
                    const seqFileName = await yemot.getNextSequenceFileName(cleanFolder || "/");
                    
                    const uploadPath = cleanFolder ? `ivr2:/${cleanFolder}/${seqFileName}.wav` : `ivr2:/${seqFileName}.wav`;
                    await yemot.uploadFile(uploadPath, ttsForSave);

                    responseBuilder = new YemotCommandBuilder("read")
                        .addText(`הקובץ נשמר בהצלחה כקובץ מספר ${seqFileName}`)
                        .addText("האם תרצו להגדיר שלוחה זו כברירת המחדל לשמירות הבאות לאישור הקישו 1 לסיום הקישו 2")
                        .setReadDigitsAdvanced("SetDefaultChoice", 1, 1, 10, true, false, false);
                } 
                else if (query.SaveTypeChoice === "2") {
                    // אם נבחרה הודעת מערכת - מבקשים 4 ספרות של מספר ההודעה
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("אנא הקישו את מספר הודעת המערכת בארבע ספרות ובסיום הקישו סולמית")
                        .setReadDigitsAdvanced("SystemMessageNumber", 4, 4, 10, true, false, false);
                } 
                else {
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("בחירה לא חוקית לשמירה כקובץ רגיל הקישו 1 להודעת מערכת הקישו 2")
                        .setReadDigitsAdvanced("SaveTypeChoice", 1, 1, 10, true, false, false);
                }
                break;

            case 302:
                // ====================================================================
                // שלב 302: שמירת הקובץ כהודעת מערכת MXXXX
                // ====================================================================
                let msgNumber = query.SystemMessageNumber;
                if (!msgNumber || msgNumber.length !== 4) {
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText("מספר הודעה לא תקין אנא הקישו ארבע ספרות בדיוק")
                        .setReadDigitsAdvanced("SystemMessageNumber", 4, 4, 10, true, false, false);
                    break;
                }

                let targetSystemFolder = query.TargetFolderDefault === "0" ? "" : query.TargetFolderDefault;
                const cleanSystemFolder = cleanAndSanitizeFolder(targetSystemFolder);
                const ttsBufferForSystem = await gemini.downloadFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_tts.wav`);
                
                // הרכבת שם הקובץ עם האות M בתחילתו
                const systemFileName = `M${msgNumber}.wav`;
                const systemUploadPath = cleanSystemFolder ? `ivr2:/${cleanSystemFolder}/${systemFileName}` : `ivr2:/${systemFileName}`;
                
                // העלאת הקובץ לימות המשיח
                await yemot.uploadFile(systemUploadPath, ttsBufferForSystem);

                responseBuilder = new YemotCommandBuilder("id_list_message")
                    .addText(`הקובץ נשמר בהצלחה כהודעת מערכת ${systemFileName} בשלוחה המבוקשת`)
                    .addGoToFolder("/");
                break;
            

            case 4:  // שמירה רגילה
            case 55: // שמירת עותק
                // ====================================================================
                // שלב 5 + 55: תיוק הקובץ בשלוחת היעד 
                // ====================================================================
                let targetFolder = query.TargetFolderDefault || query.TargetFolderCopy;
                
                if (targetFolder === undefined) { 
                    responseBuilder = new YemotCommandBuilder("go_to_folder").addText("/"); 
                    break; 
                }
                
                if (targetFolder === "0") {
                    targetFolder = "";
                }
                
                const cleanFolder = cleanAndSanitizeFolder(targetFolder); 
                const ttsForSave = await yemot.downloadFile(`ivr2:${TEMP_FOLDER}/${ApiCallId}_tts.wav`);
                const seqFileName = await yemot.getNextSequenceFileName(cleanFolder || "/");
                
                const uploadPath = cleanFolder ? `ivr2:/${cleanFolder}/${seqFileName}.wav` : `ivr2:/${seqFileName}.wav`;
                await yemot.uploadFile(uploadPath, ttsForSave);

                if (state === 55) { 
                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText(`העותק נשמר בהצלחה כקובץ מספר ${seqFileName} תודה ולהתראות`)
                        .addGoToFolder("/"); 
                } else { 
                    responseBuilder = new YemotCommandBuilder("read")
                        .addText(`הקובץ נשמר בהצלחה כקובץ מספר ${seqFileName}`)
                        .addText("האם תרצו להגדיר שלוחה זו כברירת המחדל לשמירות הבאות לאישור הקישו 1 לסיום הקישו 2")
                        .setReadDigitsAdvanced("SetDefaultChoice", 1, 1, 10, true, false, false);
                }
                break;

            case 5:
                // ====================================================================
                // שלב 6: עדכון מועדפים במסד הנתונים ופרידה
                // ====================================================================
                if (query.SetDefaultChoice === "1" && query.TargetFolderDefault !== undefined) {
                    const prefPathTxt = `ivr2:/Preferences/${ApiPhone}.txt`;
                    const finalPrefs = cleanAndSanitizeFolder(query.TargetFolderDefault);
                    await yemot.uploadTextFile(prefPathTxt, finalPrefs);
                    
                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText("שלוחת ברירת המחדל עודכנה בהצלחה תודה ולהתראות")
                        .addGoToFolder("/");
                } else {
                    responseBuilder = new YemotCommandBuilder("id_list_message")
                        .addText("תודה ולהתראות")
                        .addGoToFolder("/");
                }
                break;

            default:
                responseBuilder = new YemotCommandBuilder("go_to_folder").addText("/");
        }

        // בניית תגובה סופית ושמירת משתני המצב לאורך כל השיחה
        yemotFinalResponse = responseBuilder.build();
        if (yemotFinalResponse.includes("read=") || yemotFinalResponse.includes("id_list_message=")) {
            yemotFinalResponse += `&api_add_99=yemot_token=${encodeURIComponent(YEMOT_TOKEN)}`;
            
            if (query.VoiceGender) yemotFinalResponse += `&api_add_98=VoiceGender=${query.VoiceGender}`;
            if (query.VoiceIndex) yemotFinalResponse += `&api_add_97=VoiceIndex=${query.VoiceIndex}`;
            if (query.TargetFolderDefault) yemotFinalResponse += `&api_add_96=TargetFolderDefault=${query.TargetFolderDefault}`;
            if (query.SaveTypeChoice) yemotFinalResponse += `&api_add_95=SaveTypeChoice=${query.SaveTypeChoice}`;
            if (query.SystemMessageNumber) yemotFinalResponse += `&api_add_94=SystemMessageNumber=${query.SystemMessageNumber}`;
        }

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.status(200).send(yemotFinalResponse);

    } catch (error) {
        TelemetryLogger.error("MainHandler", "CriticalError", "קריסת שרת:", error);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.status(200).send("id_list_message=t-אירעה שגיאה קריטית במערכת אנו מתנצלים&go_to_folder=/");
    }
};
