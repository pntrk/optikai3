import { UniversalFilePayload } from "../utils/universalFileParser";
import { ScenarioQuestion } from "../utils/maarifScenarios";

export interface CriterionBreakdown {
  criterion: string;
  maxPoints: number;
  earnedPoints: number;
  status: "tam" | "kismi" | "eksik" | string;
  evidence: string;
}

export interface AuditSummary {
  missingQuestionsBackfilled: number;
  contradictionsRepaired: number;
  strictnessAdjustments: number;
  lowConfidenceQuestions: number[];
  verificationMode: string;
}

export interface QuestionEvaluation {
  questionNo: number;
  theme?: string;
  topic?: string;
  learningOutcomeCode?: string;
  learningOutcome: string;
  processComponent?: string;
  cognitiveLevel?: "Basit Bilişsel Süreçler" | "Karmaşık Bilişsel Süreçler" | string;
  maxScore: number;
  awardedScore: number;
  extractedQuestionText?: string;
  transcribedAnswer: string;
  normalizedStudentSteps?: string;
  expectedIdealAnswer?: string;
  reasoningSummary?: string;
  ocrConfidence?: "Yüksek" | "Orta" | "Düşük" | string;
  ocrUncertaintyReason?: string;
  auditFlags?: string[];
  autoRepaired?: boolean;
  errorType?:
    | "Yok"
    | "Kavram Yanılgısı"
    | "İşlem / Hesap Hatası"
    | "Eksik Gerekçelendirme"
    | "Birim / Sembol Eksikliği"
    | "Dil ve Anlatım Eksikliği"
    | "Boş / Cevapsız"
    | string;
  remediationTip?: string;
  criteriaBreakdown?: CriterionBreakdown[];
  matchedCriteria: string[];
  missingCriteria: string[];
  teacherFeedback: string;
}

export interface GradingOptions {
  strictness?: "esnek" | "standart" | "titiz";
  subjectName?: string;
  gradeLevel?: string;
  examTerm?: string;
  scenarioNo?: string;
  examTitle?: string;
  scenarioQuestions?: ScenarioQuestion[];
  useLockedTemplateOnly?: boolean;
}

export interface GradingResult {
  id?: string;
  gradedAt?: string;
  paperIndex?: number;
  strictness?: "esnek" | "standart" | "titiz";
  subjectName?: string;
  gradeLevel?: string;
  examTerm?: string;
  scenarioNo?: string;
  examTitle?: string;
  studentName: string;
  studentNumber: string;
  className: string;
  totalScore: number;
  maxTotalScore?: number;
  achievementLevel?: string;
  executiveSummary?: string;
  questions: QuestionEvaluation[];
  overallStrengths: string;
  overallImprovements: string;
  approvedQuestionNos?: number[];
  auditSummary?: AuditSummary;
}

export interface ExtractedScenarioResponse {
  title?: string;
  subjectName?: string;
  gradeLevel?: string;
  examTerm?: string;
  scenarioNo?: string;
  preserveOriginalRubric?: boolean;
  questions: ScenarioQuestion[];
}

export interface OcrAnswerItem {
  questionNo: number;
  transcribedText: string;
  ocrConfidence: "Yüksek" | "Orta" | "Düşük" | string;
  ocrUncertaintyReason?: string;
}

export interface OcrPaperResponse {
  detectedStudentName: string;
  detectedStudentNumber: string;
  detectedClassName: string;
  rawFullText?: string;
  answers: OcrAnswerItem[];
}

export interface PreparedStudentPaper {
  id: string;
  file: UniversalFilePayload;
  ocrStatus: "pending" | "processing" | "ready" | "error";
  ocrSource?: "local_text" | "gemini_ocr" | "teacher_edited";
  ocrError?: string;
  detectedStudentName: string;
  detectedStudentNumber: string;
  detectedClassName: string;
  answers: OcrAnswerItem[];
}

/**
 * Dijital metin tabanlı öğrenci kağıtlarını (TXT, DOCX, manuel giriş) yapay zeka tokeni
 * harcamadan tarayıcıda soru bazlı OCR yapısına ayrıştırır.
 */
export function parseDigitalTextToOcr(
  file: UniversalFilePayload,
  expectedQuestionNos: number[]
): OcrPaperResponse {
  const fullText = String(file.extractedText || "").replace(/\r\n/g, "\n").trim();

  const nameMatch = fullText.match(
    /(?:öğrenci\s*ad[ıi]\s*soyad[ıi]|ad[ıi]\s*soyad[ıi]|öğrenci\s*ad[ıi]|ad\s*soyad|öğrenci)\s*[:=-]\s*([^\n|]+)/i
  );
  const noMatch = fullText.match(
    /(?:okul\s*no|öğrenci\s*no|numara|no)\s*[:=-]\s*([0-9A-Za-z-]+)/i
  );
  const classMatch = fullText.match(
    /(?:sınıf\s*\/\s*şube|sınıf|şube)\s*[:=-]\s*([^\n|]+)/i
  );

  const detectedStudentName =
    nameMatch?.[1]?.trim() ||
    file.fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() ||
    "Öğrenci";
  const detectedStudentNumber = noMatch?.[1]?.trim() || "";
  const detectedClassName = classMatch?.[1]?.trim() || "";

  // Soru / Cevap başlıklarına göre böl (örn: "Soru 1:", "Cevap 1:", "S.1)", "1.", "1)")
  const answerMap = new Map<number, string>();
  const markerRegex =
    /(?:^|\n)\s*(?:(?:soru|cevap|s)\s*\.?\s*(\d{1,2})\s*[:.)\-]|(\d{1,2})\s*[.)\-]\s*(?:cevap\s*[:.)\-]?)?)/gi;

  const matches: { qNo: number; start: number; contentStart: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = markerRegex.exec(fullText)) !== null) {
    const qNo = Number(m[1] || m[2]);
    if (qNo >= 1 && qNo <= 50) {
      matches.push({
        qNo,
        start: m.index,
        contentStart: m.index + m[0].length,
      });
    }
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : fullText.length;
    const snippet = fullText.slice(cur.contentStart, nextStart).trim();
    if (snippet) {
      const prev = answerMap.get(cur.qNo);
      answerMap.set(cur.qNo, prev ? `${prev}\n${snippet}` : snippet);
    }
  }

  const targetNos =
    expectedQuestionNos.length > 0
      ? [...expectedQuestionNos].sort((a, b) => a - b)
      : Array.from(answerMap.keys()).sort((a, b) => a - b);

  const finalNos = targetNos.length > 0 ? targetNos : [1];
  const answers: OcrAnswerItem[] = finalNos.map((qNo) => {
    const found = answerMap.get(qNo);
    if (found) {
      return {
        questionNo: qNo,
        transcribedText: found,
        ocrConfidence: "Yüksek",
        ocrUncertaintyReason: "",
      };
    }
    if (matches.length === 0 && qNo === finalNos[0] && fullText) {
      return {
        questionNo: qNo,
        transcribedText: fullText,
        ocrConfidence: "Yüksek",
        ocrUncertaintyReason: "",
      };
    }
    return {
      questionNo: qNo,
      transcribedText: "Boş bırakılmış.",
      ocrConfidence: "Yüksek",
      ocrUncertaintyReason: "",
    };
  });

  return {
    detectedStudentName,
    detectedStudentNumber,
    detectedClassName,
    rawFullText: fullText,
    answers,
  };
}

/**
 * Adım 02'de hazırlanıp doğrulanmış OCR metnini Adım 03 karşılaştırması için
 * sıfır görsel yükü taşıyan saf metin paketine dönüştürür (Minimum Token).
 */
export function serializePreparedPaperToPayload(
  paper: PreparedStudentPaper
): UniversalFilePayload {
  const headerLines = [
    `Öğrenci Adı: ${paper.detectedStudentName || "Belirtilmemiş"}`,
    paper.detectedStudentNumber ? `Öğrenci No: ${paper.detectedStudentNumber}` : "",
    paper.detectedClassName ? `Sınıf/Şube: ${paper.detectedClassName}` : "",
    `OCR Kaynağı: ${
      paper.ocrSource === "teacher_edited"
        ? "Öğretmen Tarafından Doğrulanmış/Düzenlenmiş OCR"
        : paper.ocrSource === "local_text"
        ? "Dijital Metin (Tam Netlik)"
        : "Yapay Zeka OCR Deşifresi"
    }`,
  ].filter(Boolean);

  const answerLines = [...paper.answers]
    .sort((a, b) => a.questionNo - b.questionNo)
    .map((ans) => {
      const uncertainty = ans.ocrUncertaintyReason
        ? ` | OCR Belirsizlik Notu: ${ans.ocrUncertaintyReason}`
        : "";
      return `[Soru ${ans.questionNo} | OCR Güveni: ${ans.ocrConfidence || "Yüksek"}${uncertainty}]\n${
        ans.transcribedText?.trim() || "Boş bırakılmış."
      }`;
    });

  return {
    fileName: paper.file.fileName,
    mode: "text",
    extractedText: `${headerLines.join(" | ")}\n\n${answerLines.join("\n\n")}`,
  };
}

export async function extractScenarioFromRubric(
  rubric: UniversalFilePayload,
  options?: { preserveExactRubric?: boolean }
): Promise<ExtractedScenarioResponse> {
  const response = await fetch("/api/maarif/extract-scenario", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      rubric,
      preserveExactRubric: options?.preserveExactRubric ?? true,
    }),
  });

  if (!response.ok) {
    let errorMsg = `Sunucu hatası (${response.status})`;
    try {
      const errData = await response.json();
      if (errData?.error) errorMsg = errData.error;
    } catch {
      // ignore
    }
    throw new Error(errorMsg);
  }

  return (await response.json()) as ExtractedScenarioResponse;
}

/**
 * Adım 02: Taranmış öğrenci kağıdını (görsel/PDF) karşılaştırma öncesinde
 * soru bazlı yapılandırılmış OCR metnine çevirir.
 */
export async function ocrStudentPaperWithGemini(
  studentPaper: UniversalFilePayload,
  options?: { questionNos?: number[]; subjectName?: string }
): Promise<OcrPaperResponse> {
  const response = await fetch("/api/maarif/ocr-paper", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      studentPaper,
      questionNos: options?.questionNos || [],
      subjectName: options?.subjectName || "",
    }),
  });

  if (!response.ok) {
    let errorMsg = `Sunucu hatası (${response.status})`;
    try {
      const errData = await response.json();
      if (errData?.error) errorMsg = errData.error;
    } catch {
      // ignore
    }
    throw new Error(errorMsg);
  }

  return (await response.json()) as OcrPaperResponse;
}

export async function gradeExamWithGemini(
  rubric: UniversalFilePayload | null,
  studentPaper: UniversalFilePayload,
  options?: GradingOptions
): Promise<GradingResult> {
  const response = await fetch("/api/maarif/grade", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      // Hafızada kilitli cevap anahtarı şablonu varsa ham dosyayı tekrar gönderme (Token Tasarrufu)
      rubric: options?.useLockedTemplateOnly ? null : rubric,
      studentPaper,
      options,
    }),
  });

  if (!response.ok) {
    let errorMsg = `Sunucu hatası (${response.status})`;
    try {
      const errData = await response.json();
      if (errData?.error) {
        errorMsg = errData.error;
      }
    } catch {
      // ignore json parse error
    }
    throw new Error(errorMsg);
  }

  const data = await response.json();
  return data as GradingResult;
}

/**
 * Çoklu taranmış öğrenci kağıtlarını hafızadaki kilitli cevap anahtarı şablonuna göre
 * tek API isteğinde (batch) şablon formatına dönüştürüp gerekçeli puanlar.
 */
export async function gradeExamBatchWithGemini(
  rubric: UniversalFilePayload | null,
  studentPapers: UniversalFilePayload[],
  options?: GradingOptions
): Promise<GradingResult[]> {
  if (studentPapers.length === 1) {
    const single = await gradeExamWithGemini(rubric, studentPapers[0], options);
    return [single];
  }

  const response = await fetch("/api/maarif/grade-batch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      rubric: options?.useLockedTemplateOnly ? null : rubric,
      studentPapers,
      options,
    }),
  });

  if (!response.ok) {
    let errorMsg = `Sunucu hatası (${response.status})`;
    try {
      const errData = await response.json();
      if (errData?.error) {
        errorMsg = errData.error;
      }
    } catch {
      // ignore
    }
    throw new Error(errorMsg);
  }

  const data = await response.json();
  return Array.isArray(data?.results) ? (data.results as GradingResult[]) : [];
}
