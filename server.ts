import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const PORT = 3000;

interface UniversalFilePayload {
  fileName: string;
  mode: "inlineData" | "text";
  mimeType?: string;
  base64Data?: string;
  extractedText?: string;
  rawXml?: string;
}

interface ScenarioCriterionInput {
  id?: string;
  description: string;
  points: number;
}

interface ScenarioQuestionInput {
  questionNo: number;
  theme?: string;
  topic?: string;
  learningOutcomeCode?: string;
  learningOutcome: string;
  processComponent?: string;
  cognitiveLevel?: string;
  maxScore: number;
  expectedAnswer?: string;
  attentionPoints?: string[];
  criteria?: ScenarioCriterionInput[];
}

interface GradingOptions {
  strictness?: "esnek" | "standart" | "titiz";
  subjectName?: string;
  gradeLevel?: string;
  examTerm?: string;
  scenarioNo?: string;
  examTitle?: string;
  scenarioQuestions?: ScenarioQuestionInput[];
  useLockedTemplateOnly?: boolean;
}

function toGeminiPart(file: UniversalFilePayload, label: string) {
  if (file.mode === "inlineData" && file.base64Data && file.mimeType) {
    return [
      { text: `[${label}: ${file.fileName}]` },
      { inlineData: { mimeType: file.mimeType, data: file.base64Data } },
    ];
  }
  return [
    {
      text: `[${label} (${file.fileName})]:\n${file.extractedText || ""}`,
    },
  ];
}

function getStrictnessInstruction(strictness?: "esnek" | "standart" | "titiz"): string {
  if (strictness === "esnek") {
    return `SEÇİLEN OKUMA MODU: ESNEK MOD (GİDİŞ YOLU, YÖNTEM VE ANLAMSAL EŞDEĞERLİK ODAKLI)
1. FARKLI KELİMELER VE ÖZGÜN İFADE KABULÜ: Öğrenci cevap anahtarındaki kelimeleri birebir kullanmasa bile aynı kavramı kendi cümleleriyle, eş anlamlı ifadelerle veya günlük dille doğru açıkladıysa TAM PUAN ver.
2. GİDİŞ YOLU VE ARA BASAMAK ÖDÜLLENDİRMESİ: Sayısal ve analitik sorularda öğrencinin kurduğu denklem, çizim, mantıksal strateji veya gidiş yolu doğruysa, son adımda aritmetik/işlem hatası yapsa bile gidiş yolu ve yöntem alt kriterlerine TAM PUAN ver; yalnızca sonuç kriterinden puan kır.
3. YAZIM VE SEMBOL TOLERANSI: İmla hataları, devrik cümleler veya unutulan ufak sembollerden puan kırma.`;
  }
  if (strictness === "titiz") {
    return `SEÇİLEN OKUMA MODU: KATI / TİTİZ MOD (TAM KRİTER, AKADEMİK TERMİNOLOJİ VE KESİN ADIM KİLİDİ)
1. BİREBİR AKADEMİK KAVRAM VE TERMİNOLOJİ ŞARTI: Cevap anahtarı şablonundaki temel bilimsel/akademik kavramların, formüllerin, sembollerin ve birimlerin eksiksiz yer almasını şart koş. Farklı/gündelik kelimelerle üstü kapalı veya yuvarlak ifadelerle yazılmış yanıtlara ilgili kriterden PUAN VERME (0 puan).
2. EKSİKSİZ İŞLEM BASAMAĞI: Ara işlem basamaklarını atlayan, gerekçesini yazmayan veya birimini unutan öğrenciden ilgili alt kriter puanını kes.
3. KANIT ZORUNLULUĞU: Verilen her puan öğrencinin kağıdındaki açık ve tam ifadeye dayanmalıdır.`;
  }
  return `SEÇİLEN OKUMA MODU: STANDART MOD (MEB MAARİF DENGELİ ÖLÇME VE DEĞERLENDİRME)
1. ŞABLON UYUMU: Hafızadaki cevap anahtarı şablonunda yer alan ideal cevap adımlarını ve alt kriter puanlarını esas al.
2. DENGELİ GİDİŞ YOLU VE KAVRAM PUANLAMASI: Kavramsal olarak doğru olan eşdeğer ifadeleri kabul et; sayısal sorularda doğru gidiş yoluna ilgili alt kriter puanını eksiksiz ver, ancak temel kavram yanılgısı veya işlem eksikliği varsa yalnızca ilgili alt kriterden orantılı puan kır.`;
}

function getSubjectSpecificGuidance(subjectName?: string): string {
  const s = (subjectName || "").toLowerCase();
  if (s.includes("matematik")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (MATEMATİK): Cebirsel ifadeleri, kesir/üs/kök gösterimlerini, geometrik çizimleri ve eşitlik adımlarını satır satır çözümle.`;
  }
  if (s.includes("biyoloji")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (BİYOLOJİ): Hücresel yapılar, metabolik tepkimeler, sistemler, sınıflandırma ve deney değişkenlerini dikkatle oku.`;
  }
  if (s.includes("fizik") || s.includes("kimya") || s.includes("fen")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (FEN / FİZİK / KİMYA): Fiziksel büyüklükleri, vektörleri, birimleri (N, J, m/s, mol vb.), kimyasal formül ve tepkime denklemlerini dikkatle oku.`;
  }
  if (s.includes("edebiyat") || s.includes("türkçe")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (TÜRK DİLİ VE EDEBİYATI / TÜRKÇE): Metin çözümleme (yapı, tema, dil/üslup) ve yazma kriterlerini (içerik, planlama, bağdaşıklık, imla) ayrı ayrı değerlendir.`;
  }
  if (s.includes("coğrafya")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (COĞRAFYA): Harita, koordinat/ölçek, grafik yorumlama ve mekânsal dağılış-nedensellik ilkelerini değerlendir.`;
  }
  if (s.includes("felsefe")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (FELSEFE): Felsefi kavramların doğruluğunu, metindeki argüman çözümlemesini ve mantıksal tutarlılığı değerlendir.`;
  }
  if (s.includes("din kültürü") || s.includes("dkab")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (DKAB): Ayet/hadis/sure meali çıkarımlarını ve dini-ahlaki kavramların doğru ilişkilendirilmesini değerlendir.`;
  }
  if (s.includes("ingilizce")) {
    return `BRANŞ ÖZEL OKUMA PRENSİBİ (İNGİLİZCE): Reading comprehension doğruluğunu, iletişimsel amacı (task fulfillment) ve hedef kelime/dil bilgisi kullanımını değerlendir.`;
  }
  return `BRANŞ ÖZEL OKUMA PRENSİBİ (SOSYAL BİLGİLER / TARİH / İNKILAP TARİHİ): Tarihsel kaynak/harita/kronoloji yorumlarını, neden-sonuç ilişkisini ve dönemsel kavram doğruluğunu değerlendir.`;
}

/**
 * Hafızadaki Cevap Anahtarı Şablonunu düşük token tüketimli, kesin referans formatında serileştirir.
 */
function formatStructuredScenario(questions?: ScenarioQuestionInput[]): string {
  if (!questions || questions.length === 0) return "";
  const lines = [
    "HAFIZADAKİ KİLİTLİ CEVAP ANAHTARI ŞABLONU (TÜM ÖĞRENCİ KAĞITLARI BU ŞABLONDAKİ PUAN VE KRİTERLERE GÖRE PUANLANACAKTIR):",
  ];
  questions.forEach((q) => {
    const cList = (q.criteria || [])
      .map((c, idx) => `K${idx + 1}(${c.points}p): ${c.description}`)
      .join(" | ");
    const attentionList = Array.isArray(q.attentionPoints) && q.attentionPoints.length > 0
      ? `\n  Okurken Dikkat Edilecek Kurallar: ${q.attentionPoints.join(" ; ")}`
      : "";
    lines.push(
      `[S.${q.questionNo} | Tam Puan:${q.maxScore}p | Başlık/Kazanım:${q.learningOutcomeCode || `S.${q.questionNo}`} - ${q.learningOutcome}]\n` +
        `  Beklenen Cevap Anahtarı: ${q.expectedAnswer || "-"}\n` +
        `  Puanlama Alt Kriterleri: ${cList || `Tam Doğru Çözüm (${q.maxScore}p)`}${attentionList}`
    );
  });
  return lines.join("\n");
}

function getGradedPaperSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      paperIndex: { type: Type.NUMBER },
      studentName: { type: Type.STRING },
      studentNumber: { type: Type.STRING },
      className: { type: Type.STRING },
      subjectName: { type: Type.STRING },
      gradeLevel: { type: Type.STRING },
      examTerm: { type: Type.STRING },
      scenarioNo: { type: Type.STRING },
      examTitle: { type: Type.STRING },
      totalScore: { type: Type.NUMBER },
      maxTotalScore: { type: Type.NUMBER },
      achievementLevel: { type: Type.STRING },
      executiveSummary: { type: Type.STRING },
      questions: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            questionNo: { type: Type.NUMBER },
            theme: { type: Type.STRING },
            topic: { type: Type.STRING },
            learningOutcomeCode: { type: Type.STRING },
            learningOutcome: { type: Type.STRING },
            processComponent: { type: Type.STRING },
            cognitiveLevel: { type: Type.STRING },
            maxScore: { type: Type.NUMBER },
            awardedScore: { type: Type.NUMBER },
            extractedQuestionText: { type: Type.STRING },
            transcribedAnswer: { type: Type.STRING },
            normalizedStudentSteps: { type: Type.STRING },
            expectedIdealAnswer: { type: Type.STRING },
            reasoningSummary: { type: Type.STRING },
            ocrConfidence: { type: Type.STRING },
            ocrUncertaintyReason: { type: Type.STRING },
            errorType: { type: Type.STRING },
            remediationTip: { type: Type.STRING },
            criteriaBreakdown: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  criterion: { type: Type.STRING },
                  maxPoints: { type: Type.NUMBER },
                  earnedPoints: { type: Type.NUMBER },
                  status: { type: Type.STRING },
                  evidence: { type: Type.STRING },
                },
                required: [
                  "criterion",
                  "maxPoints",
                  "earnedPoints",
                  "status",
                  "evidence",
                ],
              },
            },
            matchedCriteria: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            missingCriteria: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            teacherFeedback: { type: Type.STRING },
          },
          required: [
            "questionNo",
            "learningOutcome",
            "maxScore",
            "awardedScore",
            "transcribedAnswer",
            "normalizedStudentSteps",
            "expectedIdealAnswer",
            "reasoningSummary",
            "ocrConfidence",
            "errorType",
            "criteriaBreakdown",
            "matchedCriteria",
            "missingCriteria",
            "teacherFeedback",
          ],
        },
      },
      overallStrengths: { type: Type.STRING },
      overallImprovements: { type: Type.STRING },
    },
    required: [
      "studentName",
      "totalScore",
      "maxTotalScore",
      "questions",
      "overallStrengths",
      "overallImprovements",
    ],
  };
}

function isExplicitBlankAnswer(rawText: string): boolean {
  const cleaned = rawText.trim().toLowerCase().replace(/[.!?,:;]+$/g, "").trim();
  if (!cleaned) return true;
  const blankSet = new Set([
    "boş",
    "boş bırakılmış",
    "boş bırakıldı",
    "cevapsız",
    "cevap yok",
    "yanıt yok",
    "yanıt bulunamadı",
    "yanıt tespit edilmedi",
    "yazılmamış",
    "yok",
    "-",
    "--",
    "...",
    "karalanmış",
    "tamamı karalanmış",
    "üstü çizili",
  ]);
  return blankSet.has(cleaned);
}

function normalizeOcrConfidenceLevel(
  rawConfidence: unknown,
  transcribedAnswer: string,
  uncertaintyReason: string
): "Yüksek" | "Orta" | "Düşük" {
  const norm = String(rawConfidence || "").trim().toLowerCase();
  const unreadableMatches = transcribedAnswer.match(/\[okunamad[ıi]|\[belirsiz\]/gi) || [];

  let resolved: "Yüksek" | "Orta" | "Düşük" = norm.includes("düşük") || norm.includes("dusuk") || norm.includes("low")
    ? "Düşük"
    : norm.includes("orta") || norm.includes("medium")
    ? "Orta"
    : "Yüksek";

  if (unreadableMatches.length >= 2) {
    resolved = "Düşük";
  } else if (unreadableMatches.length === 1 && resolved === "Yüksek") {
    resolved = "Orta";
  } else if (uncertaintyReason.trim().length > 0 && resolved === "Yüksek") {
    resolved = "Orta";
  }

  return resolved;
}

/**
 * KATMAN 2: Sunucu Tarafı Çift Katmanlı Doğrulama, Soru Tamamlama ve Çelişki Onarım Motoru
 * 1. Soru Tamlığı Kilidi: Kilitli cevap anahtarındaki her soruyu (1..N) garanti eder; atlanan soruyu tamamlar.
 * 2. Boş/Karalanmış Cevap Kilidi: Boş bırakılan soruya kesinlikle >0 puan verilmesini engeller.
 * 3. Semantik Kanıt-Puan-Durum Çelişki Denetçisi: Kriter kanıtı ile puan/durum arasındaki mantıksal çelişkileri yakalar ve düzeltir.
 * 4. Okuma Modu Kilidi & Aritmetik Toplam Kilidi: Alt kriter toplamını soru puanına, soru puanlarını sınav toplamına eşitler.
 */
function normalizeAndValidateGradedPaper(rawResult: any, options?: GradingOptions) {
  if (!rawResult || typeof rawResult !== "object") return rawResult;

  const rawQuestions: any[] = Array.isArray(rawResult.questions) ? rawResult.questions : [];
  const templateQuestions = Array.isArray(options?.scenarioQuestions)
    ? [...options!.scenarioQuestions].sort((a, b) => a.questionNo - b.questionNo)
    : [];

  let missingQuestionsBackfilled = 0;
  let contradictionsRepaired = 0;
  let strictnessAdjustments = 0;
  const lowConfidenceQuestions: number[] = [];

  // Kilitli şablon varsa 1..N tüm soruları indeksle ve eksikleri deterministik olarak tamamla
  interface AlignedQuestionPair {
    rawQ: any | null;
    scenarioMatch?: ScenarioQuestionInput;
    fallbackNo: number;
  }

  const alignedPairs: AlignedQuestionPair[] = [];
  if (templateQuestions.length > 0) {
    const usedRawIndices = new Set<number>();
    templateQuestions.forEach((sq, idx) => {
      let foundIdx = rawQuestions.findIndex(
        (rq, rIdx) => !usedRawIndices.has(rIdx) && Number(rq?.questionNo) === Number(sq.questionNo)
      );
      if (foundIdx === -1 && rawQuestions.length === templateQuestions.length && !usedRawIndices.has(idx)) {
        foundIdx = idx;
      }
      if (foundIdx !== -1) {
        usedRawIndices.add(foundIdx);
        alignedPairs.push({
          rawQ: rawQuestions[foundIdx],
          scenarioMatch: sq,
          fallbackNo: sq.questionNo,
        });
      } else {
        alignedPairs.push({
          rawQ: null,
          scenarioMatch: sq,
          fallbackNo: sq.questionNo,
        });
      }
    });
  } else {
    rawQuestions.forEach((rq, idx) => {
      alignedPairs.push({
        rawQ: rq,
        scenarioMatch: undefined,
        fallbackNo: Number(rq?.questionNo) || idx + 1,
      });
    });
  }

  let normalizedTotal = 0;
  let normalizedMaxTotal = 0;

  const validatedQuestions = alignedPairs.map(({ rawQ, scenarioMatch, fallbackNo }) => {
    const auditFlags: string[] = [];
    let autoRepaired = false;

    const qNo = scenarioMatch?.questionNo ?? Number(rawQ?.questionNo) ?? fallbackNo;
    const qMax = Math.max(0, Number(scenarioMatch?.maxScore ?? rawQ?.maxScore) || 0);
    const templateCriteria = scenarioMatch?.criteria || [];

    // Durum A: Soru model tarafından hiç döndürülmemiş (Eksik soru otomatik tamamlama)
    if (!rawQ) {
      missingQuestionsBackfilled += 1;
      autoRepaired = true;
      auditFlags.push(
        `Soru ${qNo} kağıt çıktısında atlandığı için kilitli rubrik şablonundan otomatik tamamlandı (0/${qMax}p).`
      );
      const backfilledCriteria =
        templateCriteria.length > 0
          ? templateCriteria.map((tc) => ({
              criterion: tc.description,
              maxPoints: tc.points,
              earnedPoints: 0,
              status: "eksik",
              evidence: "Öğrenci kağıdında bu soruya ait yanıt tespit edilmedi (Otomatik tamamlandı).",
            }))
          : [
              {
                criterion: "Tam Doğru Çözüm",
                maxPoints: qMax,
                earnedPoints: 0,
                status: "eksik",
                evidence: "Öğrenci kağıdında bu soruya ait yanıt tespit edilmedi.",
              },
            ];

      normalizedMaxTotal += qMax;
      lowConfidenceQuestions.push(qNo);

      return {
        questionNo: qNo,
        theme: scenarioMatch?.theme || "Genel Öğrenme Alanı",
        topic: scenarioMatch?.topic || "",
        learningOutcomeCode: scenarioMatch?.learningOutcomeCode || `Ç.${qNo}`,
        learningOutcome: scenarioMatch?.learningOutcome || `Soru ${qNo}`,
        processComponent: scenarioMatch?.processComponent || "Çözümleme",
        cognitiveLevel: scenarioMatch?.cognitiveLevel || "Basit Bilişsel Süreçler",
        maxScore: qMax,
        awardedScore: 0,
        extractedQuestionText: "",
        transcribedAnswer: "Boş bırakılmış.",
        normalizedStudentSteps:
          "Öğrenci kağıdında bu soruya ait herhangi bir yanıt veya çözüm basamağı bulunamadı.",
        expectedIdealAnswer: scenarioMatch?.expectedAnswer || "-",
        reasoningSummary:
          "Çift katmanlı doğrulama kilidi: Bu soru kağıt üzerinde yanıtlanmadığı veya okuma sırasında atlandığı için kilitli cevap anahtarı şablonuyla 0 puan olarak tamamlandı.",
        ocrConfidence: "Orta",
        ocrUncertaintyReason:
          "Soru öğrenci kağıdında tespit edilemedi. Sayfanın boş olduğundan emin olmak için öğretmen kontrolü önerilir.",
        auditFlags,
        autoRepaired,
        errorType: "Boş / Cevapsız",
        remediationTip: "",
        criteriaBreakdown: backfilledCriteria,
        matchedCriteria: [],
        missingCriteria: backfilledCriteria.map(
          (c) => `${c.criterion} (0/${c.maxPoints}p - Eksik)`
        ),
        teacherFeedback: `Bu soru öğrenci kağıdında boş bırakıldığı/bulunamadığı için 0/${qMax} puan verilmiştir.`,
      };
    }

    const rawTranscribed = String(rawQ.transcribedAnswer || "").trim();
    const isBlank = isExplicitBlankAnswer(rawTranscribed);
    let uncertaintyReason = String(rawQ.ocrUncertaintyReason || "").trim();

    let criteriaList: any[] = Array.isArray(rawQ.criteriaBreakdown)
      ? rawQ.criteriaBreakdown
      : [];

    // Şablon kriter sayısıyla kriter listesini hizala
    if (templateCriteria.length > 0 && criteriaList.length !== templateCriteria.length) {
      criteriaList = templateCriteria.map((tc, cIdx) => {
        const existing = criteriaList[cIdx];
        if (existing) return existing;
        return {
          criterion: tc.description,
          maxPoints: tc.points,
          earnedPoints: isBlank ? 0 : 0,
          status: "eksik",
          evidence: isBlank
            ? "Öğrenci bu soruyu boş bırakmıştır."
            : "Alt kriter için açık öğrenci kanıtı tespit edilemedi.",
        };
      });
      if (!isBlank) {
        autoRepaired = true;
        contradictionsRepaired += 1;
        auditFlags.push(
          "Alt kriter listesi kilitli cevap anahtarı basamaklarıyla bire bir hizalandı."
        );
      }
    }

    if (criteriaList.length === 0 && templateCriteria.length > 0) {
      criteriaList = templateCriteria.map((tc) => ({
        criterion: tc.description,
        maxPoints: tc.points,
        earnedPoints: 0,
        status: "eksik",
        evidence: isBlank
          ? "Öğrenci bu soruyu boş bırakmıştır."
          : "Alt kriter değerlendirmesi şablona göre tamamlandı.",
      }));
    }

    if (criteriaList.length > 0) {
      criteriaList = criteriaList.map((cb: any, cIdx: number) => {
        const tmplC = templateCriteria[cIdx];
        const cMax = Math.max(0, Number(tmplC?.points ?? cb.maxPoints) || 0);
        const criterionDesc =
          tmplC?.description || cb.criterion || `${cIdx + 1}. Alt Kriter`;
        const evidenceText = String(cb.evidence || "").trim();
        const lowerEvidence = evidenceText.toLowerCase();

        if (isBlank) {
          if (Number(cb.earnedPoints) > 0) {
            autoRepaired = true;
            contradictionsRepaired += 1;
            auditFlags.push(
              `K${cIdx + 1}: Boş cevaba verilen ${cb.earnedPoints}p otomatik 0p olarak düzeltildi.`
            );
          }
          return {
            criterion: criterionDesc,
            maxPoints: cMax,
            earnedPoints: 0,
            status: "eksik",
            evidence:
              "Öğrenci kağıdında bu soru için yanıt bulunmamaktadır (Boş).",
          };
        }

        let cEarned = Math.max(
          0,
          Math.min(cMax, Math.round(Number(cb.earnedPoints) || 0))
        );
        const rawStatus = String(cb.status || "").trim().toLowerCase();

        // Semantik kanıt sinyalleri
        const hasNegativeAbsenceCue =
          /\b(boş\s*bırak|yanıt\s*yok|cevap\s*yok|yazılmamış|bulunmamaktadır|hiç\s*değinilmemiş|yer\s*almamaktadır|yer\s*almıyor|tamamen\s*yanlış|ilgisiz\s*yanıt)\b/i.test(
            lowerEvidence
          ) && !/\b(hata\s*yok|eksik\s*yok|yanlış\s*yok)\b/i.test(lowerEvidence);

        const hasPartialOrErrorCue =
          /\b(eksik|hatalı|yanlış|bulamamış|yapamamış|unutmuş|yarıda|kısmen|yazmamış)\b/i.test(
            lowerEvidence
          ) && !/\b(eksik\s*yok|hata\s*yok|yanlış\s*yok|eksiksiz)\b/i.test(lowerEvidence);

        const hasUnanimousFullCue =
          /\b(tamamen\s*doğru|eksiksiz\s*doğru|tam\s*uyumlu|doğru\s*ve\s*eksiksiz|tüm\s*basamaklar\s*doğru)\b/i.test(
            lowerEvidence
          ) &&
          !/\b(ancak|fakat|ama|eksik|yanlış|hatalı|yapamamış|bulamamış|unutmuş|yazmamış|yok)\b/i.test(
            lowerEvidence
          );

        // Çelişki Kilidi 1: Status vs Puan çelişkisi
        if (rawStatus === "tam" && cEarned < cMax) {
          if (hasNegativeAbsenceCue) {
            cEarned = 0;
            autoRepaired = true;
            contradictionsRepaired += 1;
            auditFlags.push(
              `K${cIdx + 1}: "Tam" durumuna rağmen kanıt olumsuz olduğu için 0p olarak düzeltildi.`
            );
          } else if (!hasPartialOrErrorCue) {
            cEarned = cMax;
            autoRepaired = true;
            contradictionsRepaired += 1;
            auditFlags.push(
              `K${cIdx + 1}: "Tam" durumu ile eksik puan çelişkisi tam puana (${cMax}p) eşitlendi.`
            );
          } else {
            autoRepaired = true;
            contradictionsRepaired += 1;
            auditFlags.push(
              `K${cIdx + 1}: Kanıtta eksiklik belirtildiği için "Tam" etiketi ${cEarned}/${cMax}p ile hizalandı.`
            );
          }
        } else if (rawStatus === "eksik" && cEarned > 0) {
          if (hasNegativeAbsenceCue || cEarned < Math.ceil(cMax * 0.4)) {
            cEarned = 0;
            autoRepaired = true;
            contradictionsRepaired += 1;
            auditFlags.push(
              `K${cIdx + 1}: "Eksik" etiketi ile ${cb.earnedPoints}p arasındaki çelişki 0p olarak düzeltildi.`
            );
          }
        }

        // Çelişki Kilidi 2: Kanıt metni vs Puan semantik çelişkisi
        if (cEarned > 0 && hasNegativeAbsenceCue) {
          cEarned = 0;
          autoRepaired = true;
          contradictionsRepaired += 1;
          auditFlags.push(
            `K${cIdx + 1}: Kanıt yanıtın olmadığını/tamamen yanlış olduğunu belirttiği için 0p olarak düzeltildi.`
          );
        } else if (cEarned === 0 && hasUnanimousFullCue && cMax > 0) {
          cEarned = cMax;
          autoRepaired = true;
          contradictionsRepaired += 1;
          auditFlags.push(
            `K${cIdx + 1}: Kanıt yanıtın eksiksiz doğru olduğunu belirttiği için ${cMax}p olarak düzeltildi.`
          );
        }

        // Okuma Modu Zorlayıcısı
        if (options?.strictness === "titiz" && cEarned > 0 && cEarned < cMax * 0.35) {
          cEarned = 0;
          strictnessAdjustments += 1;
          auditFlags.push(
            `K${cIdx + 1}: Katı okuma modu gereği yetersiz kısmi adım (<%35) 0p olarak kilitlendi.`
          );
        } else if (
          options?.strictness === "esnek" &&
          (rawStatus.includes("kismi") ||
            /\b(gidiş yolu|yöntem|strateji|eşdeğer|doğru kurmuş)\b/i.test(lowerEvidence)) &&
          cEarned > 0 &&
          cEarned < Math.ceil(cMax * 0.5)
        ) {
          cEarned = Math.ceil(cMax * 0.5);
          strictnessAdjustments += 1;
          auditFlags.push(
            `K${cIdx + 1}: Esnek mod gidiş yolu korumasıyla en az %50 (${cEarned}p) verildi.`
          );
        }

        const status =
          cMax > 0 && cEarned >= cMax ? "tam" : cEarned > 0 ? "kismi" : "eksik";

        return {
          criterion: criterionDesc,
          maxPoints: cMax,
          earnedPoints: cEarned,
          status,
          evidence:
            evidenceText ||
            (status === "tam"
              ? "Cevap anahtarı basamağıyla tam uyumlu."
              : status === "kismi"
              ? "Gidiş yolu/kavram kısmen doğru, eksik adım mevcut."
              : "Cevap anahtarındaki bu basamak öğrenci yanıtında yer almıyor."),
        };
      });
    }

    const sumFromCriteria =
      criteriaList.length > 0
        ? criteriaList.reduce((s: number, c: any) => s + (Number(c.earnedPoints) || 0), 0)
        : isBlank
        ? 0
        : Math.round(Number(rawQ.awardedScore) || 0);

    const qAwarded = isBlank ? 0 : Math.max(0, Math.min(qMax, sumFromCriteria));
    const rawModelScore = Math.round(Number(rawQ.awardedScore) || 0);
    if (rawModelScore !== qAwarded) {
      autoRepaired = true;
      contradictionsRepaired += 1;
      auditFlags.push(
        `Aritmetik kilit: Ham puan (${rawModelScore}p), alt kriter toplamıyla (${qAwarded}p) eşitlendi.`
      );
    }

    normalizedTotal += qAwarded;
    normalizedMaxTotal += qMax;

    const syncedMatched = criteriaList
      .filter((c: any) => Number(c.earnedPoints) > 0)
      .map((c: any) =>
        Number(c.earnedPoints) >= Number(c.maxPoints)
          ? `${c.criterion} (${c.earnedPoints}/${c.maxPoints}p - Tam)`
          : `${c.criterion} (${c.earnedPoints}/${c.maxPoints}p - Kısmi)`
      );

    const syncedMissing = criteriaList
      .filter((c: any) => Number(c.earnedPoints) < Number(c.maxPoints))
      .map((c: any) =>
        Number(c.earnedPoints) === 0
          ? `${c.criterion} (0/${c.maxPoints}p - Eksik)`
          : `${c.criterion} (${c.maxPoints - c.earnedPoints}p kesildi: ${c.evidence})`
      );

    const resolvedErrorType = isBlank
      ? "Boş / Cevapsız"
      : qAwarded >= qMax
      ? "Yok"
      : rawQ.errorType && rawQ.errorType !== "Yok"
      ? rawQ.errorType
      : "Eksik Gerekçelendirme";

    const ocrConfidence = normalizeOcrConfidenceLevel(
      rawQ.ocrConfidence,
      rawTranscribed,
      uncertaintyReason
    );
    if ((ocrConfidence === "Düşük" || ocrConfidence === "Orta") && !uncertaintyReason) {
      uncertaintyReason =
        ocrConfidence === "Düşük"
          ? "El yazısı düşük netlikte veya kısmen okunaksız; öğretmen doğrulaması önerilir."
          : "Bazı ifadeler orta okuma güveniyle çözümlendi; öğretmen kontrolü önerilir.";
    }
    if (ocrConfidence === "Düşük" || ocrConfidence === "Orta" || autoRepaired) {
      lowConfidenceQuestions.push(qNo);
    }

    return {
      ...rawQ,
      questionNo: qNo,
      theme: scenarioMatch?.theme || rawQ.theme || "Genel Öğrenme Alanı",
      topic: scenarioMatch?.topic || rawQ.topic || "",
      learningOutcomeCode:
        scenarioMatch?.learningOutcomeCode || rawQ.learningOutcomeCode || `Ç.${qNo}`,
      learningOutcome: scenarioMatch?.learningOutcome || rawQ.learningOutcome,
      processComponent:
        scenarioMatch?.processComponent || rawQ.processComponent || "Çözümleme",
      cognitiveLevel:
        scenarioMatch?.cognitiveLevel || rawQ.cognitiveLevel || "Basit Bilişsel Süreçler",
      maxScore: qMax,
      awardedScore: qAwarded,
      transcribedAnswer: isBlank ? "Boş bırakılmış." : rawTranscribed,
      normalizedStudentSteps:
        rawQ.normalizedStudentSteps ||
        (isBlank
          ? "Öğrenci tarafından herhangi bir çözüm basamağı veya yanıt yazılmamıştır."
          : rawTranscribed),
      expectedIdealAnswer:
        scenarioMatch?.expectedAnswer || rawQ.expectedIdealAnswer || "-",
      reasoningSummary:
        String(rawQ.reasoningSummary || "").trim() ||
        `Öğrenci yanıtı ${criteriaList.length} alt rubrik basamağı üzerinden incelenerek ${qAwarded}/${qMax} puan olarak doğrulandı.`,
      ocrConfidence,
      ocrUncertaintyReason: uncertaintyReason,
      auditFlags,
      autoRepaired,
      criteriaBreakdown: criteriaList,
      matchedCriteria: syncedMatched,
      missingCriteria: syncedMissing,
      errorType: resolvedErrorType,
      teacherFeedback: isBlank
        ? `Soru boş bırakıldığı için 0/${qMax} puan verilmiştir.`
        : rawQ.teacherFeedback ||
          `Cevap anahtarı şablonuna göre ${qAwarded}/${qMax} puan olarak değerlendirildi.`,
    };
  });

  rawResult.questions = validatedQuestions;
  rawResult.totalScore = normalizedTotal;
  rawResult.maxTotalScore = normalizedMaxTotal || 100;
  rawResult.subjectName = options?.subjectName || rawResult.subjectName;
  rawResult.gradeLevel = options?.gradeLevel || rawResult.gradeLevel;
  rawResult.examTerm = options?.examTerm || rawResult.examTerm;
  rawResult.scenarioNo = options?.scenarioNo || rawResult.scenarioNo;
  rawResult.approvedQuestionNos = Array.isArray(rawResult.approvedQuestionNos)
    ? rawResult.approvedQuestionNos
    : [];
  rawResult.auditSummary = {
    missingQuestionsBackfilled,
    contradictionsRepaired,
    strictnessAdjustments,
    lowConfidenceQuestions,
    verificationMode: "Çift Katmanlı Muhakeme & Çelişki Kilidi",
  };

  return rawResult;
}

const MAARIF_SYSTEM_INSTRUCTION = `Sen MEB 2026-2027 Türkiye Yüzyılı Maarif Modeli açık uçlu yazılı sınav ölçme, değerlendirme ve muhakeme uzmanısın.
Görevin yalnızca taranmış öğrenci kağıdındaki el yazısı kanıtlarını hafızadaki kilitli cevap anahtarı ve alt rubrik kriterleriyle tarafsız, tutarlı ve çelişkisiz biçimde karşılaştırmaktır.

TEMEL KURALLAR:
1. HİÇBİR YANIT UYDURMA YASAĞI: Öğrenci kağıdında yazmayan bir formülü, adımı veya kelimeyi cevap anahtarına bakarak öğrenci yazmış gibi kesinlikle tamamlama.
2. KARALANMIŞ / ÜSTÜ ÇİZİLİ ALANLARI DIŞLAMA: Öğrencinin üstünü çizdiği veya karaladığı kısımları puanlamaya katma. Silik veya belirsiz kelimeleri [okunamadı] olarak işaretle, ocrConfidence değerini "Orta" veya "Düşük" yap ve ocrUncertaintyReason alanına kısa neden yaz.
3. EKSİKSİZ SORU KAPSAMA: Hafızadaki şablonda yer alan 1..N arasındaki her soru numarası için mutlaka bir kayıt üret. Öğrenci bir soruyu atladıysa veya boş bıraktıysa transcribedAnswer="Boş bırakılmış", awardedScore=0 yaz; soruyu diziden kesinlikle atlama.
4. SIFIR ÇELİŞKİ DİSİPLİNİ: Önce reasoningSummary alanında öğrenci adımları ile rubrik beklentisini kıyasla, ardından criteriaBreakdown içinde her alt kriterin kanıtını (evidence), status değerini ("tam" | "kismi" | "eksik") ve puanını (earnedPoints) bu muhakemeyle %100 uyumlu ver.`;

function buildCoreGradingPrompt(
  strictnessText: string,
  subjectGuidance: string,
  contextLine: string,
  paperCount: number,
  expectedQuestionCount?: number
): string {
  return `${contextLine ? `SINAV BAĞLAMI: ${contextLine}\n` : ""}${strictnessText}

${subjectGuidance}

MUHAKEME VE ÖLÇME-PUANLAMA PROTOKOLÜ (${paperCount} KAĞIT${expectedQuestionCount ? ` · HER KAĞITTA TAM ${expectedQuestionCount} SORU` : ""}):
1. ADIM — SAF OCR DEŞİFRESİ VE ŞABLON DÖNÜŞÜMÜ:
   - Her soru için öğrencinin kağıda yazdığı gerçek ifadeyi/işlemi oku (transcribedAnswer). Okunamayan yerleri tahmin etme, [okunamadı] yaz ve ocrConfidence ("Yüksek" | "Orta" | "Düşük") ile ocrUncertaintyReason alanını doldur.
   - Yanıtı rubrik formatında basamaklandır (normalizedStudentSteps).
2. ADIM — KARŞILAŞTIRMALI MUHAKEME ZİNCİRİ (reasoningSummary):
   - Kriter puanı vermeden önce öğrencinin çözüm stratejisi/kavram kullanımı ile rubrik beklentisini 1-2 net cümleyle karşılaştır.
3. ADIM — ALT KRİTER PUANLAMA VE KANIT:
   - Şablondaki her alt kriter (criteriaBreakdown) için doğrudan öğrenci kanıtını yaz, status ("tam" | "kismi" | "eksik") ve tam sayı earnedPoints değerini belirle.
   - awardedScore mutlaka criteriaBreakdown puanlarının toplamına eşit olmalıdır.`;
}

interface ParsedGeminiError {
  code: number;
  status: string;
  rawMessage: string;
  friendlyMessage: string;
}

function parseGeminiErrorInfo(err: any): ParsedGeminiError {
  let code = Number(err?.status || err?.code || 500) || 500;
  let status = String(err?.statusText || "");
  let rawMessage = String(err?.message || "Bilinmeyen yapay zeka sunucu hatası.");

  // SDK bazen JSON string içinde {"error":{"code":503,"message":"...","status":"UNAVAILABLE"}} döndürür
  const jsonMatch = rawMessage.match(/\{[\s\S]*"error"[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed?.error) {
        code = Number(parsed.error.code) || code;
        status = String(parsed.error.status || status);
        rawMessage = String(parsed.error.message || rawMessage);
      }
    } catch {
      // ignore json parse issue
    }
  }

  const lower = `${status} ${rawMessage}`.toLowerCase();
  if (code === 503 || lower.includes("unavailable") || lower.includes("high demand")) {
    return {
      code: 503,
      status: status || "UNAVAILABLE",
      rawMessage,
      friendlyMessage:
        "Yapay zeka sunucularında geçici yoğunluk yaşanıyor (503). Sistem otomatik olarak yeniden denedi; lütfen birkaç saniye sonra 'Tekrar Dene' butonuna basın.",
    };
  }
  if (code === 429 || lower.includes("resource_exhausted") || lower.includes("quota")) {
    return {
      code: 429,
      status: status || "RESOURCE_EXHAUSTED",
      rawMessage,
      friendlyMessage:
        "Anlık istek kotası sınırına ulaşıldı (429). Kısa bir süre bekleyip tekrar deneyin veya Settings > Secrets panelinden API anahtarınızı kontrol edin.",
    };
  }
  if (
    code === 403 ||
    lower.includes("permission_denied") ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid")
  ) {
    return {
      code: code === 403 ? 403 : 400,
      status: status || "PERMISSION_DENIED",
      rawMessage,
      friendlyMessage:
        "API anahtarı doğrulanamadı. Lütfen Settings > Secrets panelinden GEMINI_API_KEY bilginizi kontrol edin.",
    };
  }

  return {
    code: code >= 400 && code < 600 ? code : 500,
    status,
    rawMessage,
    friendlyMessage: rawMessage,
  };
}

function isTransientGeminiError(info: ParsedGeminiError): boolean {
  const lower = `${info.status} ${info.rawMessage}`.toLowerCase();
  return (
    info.code === 503 ||
    info.code === 500 ||
    info.code === 502 ||
    info.code === 504 ||
    info.code === 429 ||
    lower.includes("unavailable") ||
    lower.includes("high demand") ||
    lower.includes("timeout") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed")
  );
}

const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Geçici 503 / yoğunluk hatalarına karşı üstel geri çekilmeli (exponential backoff) yeniden deneme
 * ve gerekirse ücretsiz yedek modele ('gemini-3.1-flash-lite') otomatik geçiş sağlar.
 */
async function generateContentWithResilience(
  ai: GoogleGenAI,
  requestParams: {
    contents: any;
    config: Record<string, any>;
  }
) {
  const primaryModel = "gemini-4-hydrogen";
  const retryDelaysMs = [1200, 2600];
  let lastError: any = null;

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      return await ai.models.generateContent({
        model: primaryModel,
        contents: requestParams.contents,
        config: requestParams.config,
      });
    } catch (err: any) {
      lastError = err;
      const info = parseGeminiErrorInfo(err);
      if (!isTransientGeminiError(info)) {
        throw err;
      }
      if (attempt < retryDelaysMs.length) {
        const jitter = Math.floor(Math.random() * 350);
        console.warn(
          `[Maarif Gemini] ${primaryModel} geçici hata (${info.code}), ${retryDelaysMs[attempt] + jitter}ms sonra yeniden deneniyor...`
        );
        await sleepMs(retryDelaysMs[attempt] + jitter);
      }
    }
  }

  // Tüm birincil denemeler 503/yoğunluk nedeniyle başarısız olursa ücretsiz yedek modele geç
  const primaryInfo = parseGeminiErrorInfo(lastError);
  if (primaryInfo.code === 503 || primaryInfo.code === 429) {
    try {
      console.warn(
        `[Maarif Gemini] ${primaryModel} yoğunluk nedeniyle geçici erişilemiyor; 'gemini-3.1-flash-lite' yedek modeli deneniyor.`
      );
      const { thinkingConfig: _omitThinking, ...fallbackConfig } = requestParams.config || {};
      return await ai.models.generateContent({
        model: "gemini-3.1-flash-lite",
        contents: requestParams.contents,
        config: fallbackConfig,
      });
    } catch (fallbackErr: any) {
      lastError = fallbackErr;
    }
  }

  throw lastError;
}

async function gradeSinglePaperWithGemini(
  ai: GoogleGenAI,
  rubric: UniversalFilePayload | null | undefined,
  studentPaper: UniversalFilePayload,
  options?: GradingOptions,
  paperIndex?: number
) {
  const strictnessText = getStrictnessInstruction(options?.strictness);
  const subjectGuidance = getSubjectSpecificGuidance(options?.subjectName);
  const structuredScenarioBlock = formatStructuredScenario(options?.scenarioQuestions);
  const contextLine = [
    options?.subjectName ? `Ders: ${options.subjectName}` : "",
    options?.gradeLevel ? `Sınıf: ${options.gradeLevel}` : "",
    options?.examTerm ? `Dönem: ${options.examTerm}` : "",
    options?.scenarioNo ? `Senaryo: ${options.scenarioNo}` : "",
  ]
    .filter(Boolean)
    .join(" | ");

  const contents: any[] = [];
  if (rubric && !options?.useLockedTemplateOnly) {
    contents.push(...toGeminiPart(rubric, "EK CEVAP ANAHTARI BELGESİ"));
  }
  if (structuredScenarioBlock) {
    contents.push({ text: structuredScenarioBlock });
  }
  contents.push(...toGeminiPart(studentPaper, "TARANMIŞ ÖĞRENCİ CEVAP KAĞIDI"));
  contents.push({
    text: buildCoreGradingPrompt(
      strictnessText,
      subjectGuidance,
      contextLine,
      1,
      options?.scenarioQuestions?.length
    ),
  });

  const response = await generateContentWithResilience(ai, {
    contents,
    config: {
      seed: 42,
      systemInstruction: MAARIF_SYSTEM_INSTRUCTION,
      thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
      responseMimeType: "application/json",
      responseSchema: getGradedPaperSchema(),
    },
  });

  const rawResult = JSON.parse((response.text ?? "{}").trim());
  if (typeof paperIndex === "number") {
    rawResult.paperIndex = paperIndex;
  }
  return normalizeAndValidateGradedPaper(rawResult, options);
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: "50mb" }));

  // 1. Sol Bölüm: Puanlı Cevap Anahtarını Birebir Koruyarak Yapılandırılmış Şablona Çevirme Endpoint'i
  app.post("/api/maarif/extract-scenario", async (req, res) => {
    try {
      const { rubric, preserveExactRubric = true } = req.body as {
        rubric?: UniversalFilePayload;
        preserveExactRubric?: boolean;
      };
      if (!rubric) {
        res.status(400).json({
          error: "Lütfen ayrıştırılacak puanlı cevap anahtarı veya MEB senaryo dosyasını yükleyin.",
        });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(500).json({
          error:
            "GEMINI_API_KEY tanımlı değil. Lütfen Settings > Secrets panelinden API anahtarınızı kontrol edin.",
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      });

      const exactRubricRule = preserveExactRubric
        ? `KESİN KURAL — YÜKLENEN RUBRİĞİ BİREBİR KORU:
- Belgede yazılı olan soru numaralarını, her sorunun tam puanını (maxScore), alt puanlama kriterlerini (criteria) ve öğretmenin yazdığı notları/koşulları DEĞİŞTİRMEDEN birebir aktar.
- Belgede MEB kazanım kodu veya açıklaması zaten yazıyorsa olduğu gibi koru; yazmıyorsa dışarıdan yeni kazanım uydurma, sorunun kendi konu/başlık özetini yaz ve kod olarak "S.1", "S.2" şeklinde numaralandır.
- Her soru için "attentionPoints" dizisinde, öğrenci kağıdını okurken dikkat edilmesi gereken kilit kuralları çıkar (ör. "Birim (cm/N) yazılmış mı kontrol et", "İşlem adımı doğruysa kısmi puan ver", "Şu anahtar kavram geçmeli").`
        : `- Her soru için soru numarası, konu/ünite, kazanım kodu ve açıklaması, bilişsel düzey, tam puan, ideal cevap, dikkat noktaları (attentionPoints) ve alt değerlendirme basamaklarını (criteria) çıkar.`;

      const response = await generateContentWithResilience(ai, {
        contents: [
          ...toGeminiPart(rubric, "YÜKLENEN PUANLI CEVAP ANAHTARI / RUBRİK BELGESİ"),
          {
            text: `Yüklenen yazılı sınav puanlı cevap anahtarını standart, ölçülebilir bir Cevap Anahtarı Şablonuna (JSON) dönüştür.
${exactRubricRule}
- Her sorunun alt kriter puanlarının (criteria.points) toplamı o sorunun maxScore değerine tam eşit olmalıdır.`,
          },
        ],
        config: {
          seed: 42,
          systemInstruction:
            "Sen yazılı sınav rubrik ve puanlı cevap anahtarı çözümleme uzmanısın. Öğretmenin yüklediği cevap anahtarındaki puanları, kriterleri ve değerlendirme kurallarını bozmadan, sıfır ekleme/uydurma ile yapılandırılmış şablona çevirirsin.",
          thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              subjectName: { type: Type.STRING },
              gradeLevel: { type: Type.STRING },
              examTerm: { type: Type.STRING },
              scenarioNo: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    questionNo: { type: Type.NUMBER },
                    theme: { type: Type.STRING },
                    topic: { type: Type.STRING },
                    learningOutcomeCode: { type: Type.STRING },
                    learningOutcome: { type: Type.STRING },
                    processComponent: { type: Type.STRING },
                    cognitiveLevel: { type: Type.STRING },
                    maxScore: { type: Type.NUMBER },
                    expectedAnswer: { type: Type.STRING },
                    attentionPoints: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    criteria: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          description: { type: Type.STRING },
                          points: { type: Type.NUMBER },
                        },
                        required: ["description", "points"],
                      },
                    },
                  },
                  required: [
                    "questionNo",
                    "learningOutcome",
                    "maxScore",
                    "expectedAnswer",
                    "attentionPoints",
                    "criteria",
                  ],
                },
              },
            },
            required: ["questions"],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim());

      // Alt kriter puanlarının soru tam puanına eşitliğini garanti altına al
      if (Array.isArray(parsed.questions)) {
        parsed.questions = parsed.questions.map((q: any, idx: number) => {
          const maxScore = Math.max(1, Number(q.maxScore) || 10);
          let criteria = Array.isArray(q.criteria) && q.criteria.length > 0 ? q.criteria : [];
          if (criteria.length === 0) {
            const p1 = Math.max(1, Math.floor(maxScore * 0.4));
            const p2 = Math.max(1, maxScore - p1);
            criteria = [
              { description: "1. Basamak: Doğru yöntem / kavram kurgusu", points: p1 },
              { description: "2. Basamak: Doğru işlem / gerekçeli sonuç", points: p2 },
            ];
          } else {
            const sumC = criteria.reduce((s: number, c: any) => s + (Number(c.points) || 0), 0);
            if (sumC !== maxScore && sumC > 0) {
              let running = 0;
              criteria = criteria.map((c: any, cIdx: number) => {
                if (cIdx === criteria.length - 1) {
                  return { ...c, points: Math.max(1, maxScore - running) };
                }
                const scaled = Math.max(1, Math.round(((Number(c.points) || 1) / sumC) * maxScore));
                running += scaled;
                return { ...c, points: scaled };
              });
            }
          }
          const attentionPoints = Array.isArray(q.attentionPoints)
            ? q.attentionPoints.map((a: any) => String(a || "").trim()).filter(Boolean)
            : [];
          return {
            ...q,
            questionNo: Number(q.questionNo) || idx + 1,
            maxScore,
            attentionPoints,
            criteria,
          };
        });
      }

      parsed.preserveOriginalRubric = Boolean(preserveExactRubric);
      res.json(parsed);
    } catch (error: any) {
      const info = parseGeminiErrorInfo(error);
      console.error("Maarif scenario extraction error:", info.code, info.rawMessage);
      res.status(info.code).json({
        error:
          info.friendlyMessage ||
          "Cevap anahtarı şablona dönüştürülürken hata oluştu.",
      });
    }
  });

  // 1.5 Sağ Bölüm: Taranmış Öğrenci Kağıdını Karşılaştırma Öncesi OCR Metnine Çevirme Endpoint'i (Minimum Token)
  app.post("/api/maarif/ocr-paper", async (req, res) => {
    try {
      const { studentPaper, questionNos, subjectName } = req.body as {
        studentPaper?: UniversalFilePayload;
        questionNos?: number[];
        subjectName?: string;
      };

      if (!studentPaper) {
        res.status(400).json({
          error: "Lütfen OCR metnine dönüştürülecek öğrenci kağıdını yükleyin.",
        });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(500).json({
          error:
            "GEMINI_API_KEY tanımlı değil. Lütfen Settings > Secrets panelinden API anahtarınızı kontrol edin.",
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      });

      const targetNos = Array.isArray(questionNos) && questionNos.length > 0
        ? [...questionNos].map((n) => Number(n)).filter((n) => n > 0).sort((a, b) => a - b)
        : [];
      const qListHint =
        targetNos.length > 0
          ? `Bu sınavdaki hedef soru numaraları: ${targetNos.join(", ")}. Her bir soru numarası için öğrencinin yazdığı cevabı ayrı ayrı çıkar; boş bırakılan soru için "Boş bırakılmış." yaz.`
          : "Kağıtta yanıtlanan her soru numarasını sırayla ayırarak metne çevir.";

      const response = await generateContentWithResilience(ai, {
        contents: [
          ...toGeminiPart(studentPaper, "TARANMIŞ ÖĞRENCİ YAZILI KAĞIDI"),
          {
            text: `${subjectName ? `Ders: ${subjectName}\n` : ""}${qListHint}
GÖREVİN YALNIZCA SAF OCR DEŞİFRESİDİR (PUANLAMA YAPMA):
1. Kağıt başlığındaki Öğrenci Adı Soyadı, Okul Numarası ve Sınıf/Şube bilgisini oku (yazmıyorsa boş string döndür).
2. Öğrencinin her soruya yazdığı el yazısını, matematiksel işlem basamaklarını, formülleri, birimleri ve kısa açıklamaları eksiksiz ve olduğu gibi metne dök (transcribedText).
3. Öğrencinin üzerini çizdiği veya karaladığı kısımları yok say.
4. Okunamayan veya silik kelime/rakamları tahmin etme; yerine [okunamadı] yaz, ocrConfidence değerini "Orta" veya "Düşük" yap ve ocrUncertaintyReason alanına kısa açıklama yaz.
5. Hiçbir cevabı düzeltme veya tamamlama; öğrencinin kağıda gerçekten yazdığı metni koru.`,
          },
        ],
        config: {
          seed: 42,
          systemInstruction:
            "Sen yüksek hassasiyetli Türkçe el yazısı ve matematiksel ifade OCR motorusun. Öğrenci kağıdındaki yazıları puanlama yapmadan, soru numaralarına göre saf metne çevirirsin.",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedStudentName: { type: Type.STRING },
              detectedStudentNumber: { type: Type.STRING },
              detectedClassName: { type: Type.STRING },
              answers: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    questionNo: { type: Type.NUMBER },
                    transcribedText: { type: Type.STRING },
                    ocrConfidence: { type: Type.STRING },
                    ocrUncertaintyReason: { type: Type.STRING },
                  },
                  required: ["questionNo", "transcribedText", "ocrConfidence"],
                },
              },
            },
            required: ["answers"],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim());
      const rawAnswers: any[] = Array.isArray(parsed.answers) ? parsed.answers : [];

      const finalNos =
        targetNos.length > 0
          ? targetNos
          : rawAnswers
              .map((a, idx) => Number(a?.questionNo) || idx + 1)
              .sort((a, b) => a - b);

      const usedIdx = new Set<number>();
      const normalizedAnswers = (finalNos.length > 0 ? finalNos : [1]).map((qNo, idx) => {
        let matchIdx = rawAnswers.findIndex(
          (a, rIdx) => !usedIdx.has(rIdx) && Number(a?.questionNo) === qNo
        );
        if (matchIdx === -1 && rawAnswers.length === finalNos.length && !usedIdx.has(idx)) {
          matchIdx = idx;
        }
        if (matchIdx === -1) {
          return {
            questionNo: qNo,
            transcribedText: "Boş bırakılmış.",
            ocrConfidence: "Yüksek",
            ocrUncertaintyReason: "",
          };
        }
        usedIdx.add(matchIdx);
        const raw = rawAnswers[matchIdx];
        const txt = String(raw?.transcribedText || "").trim() || "Boş bırakılmış.";
        const reason = String(raw?.ocrUncertaintyReason || "").trim();
        const conf = normalizeOcrConfidenceLevel(raw?.ocrConfidence, txt, reason);
        return {
          questionNo: qNo,
          transcribedText: isExplicitBlankAnswer(txt) ? "Boş bırakılmış." : txt,
          ocrConfidence: conf,
          ocrUncertaintyReason:
            reason ||
            (conf === "Düşük"
              ? "El yazısı düşük netlikte okundu; karşılaştırma öncesi kontrol önerilir."
              : conf === "Orta"
              ? "Bazı karakterler orta güvenle okundu; kontrol edebilirsiniz."
              : ""),
        };
      });

      res.json({
        detectedStudentName: String(parsed.detectedStudentName || "").trim(),
        detectedStudentNumber: String(parsed.detectedStudentNumber || "").trim(),
        detectedClassName: String(parsed.detectedClassName || "").trim(),
        answers: normalizedAnswers,
      });
    } catch (error: any) {
      const info = parseGeminiErrorInfo(error);
      console.error("Maarif OCR paper error:", info.code, info.rawMessage);
      res.status(info.code).json({
        error:
          info.friendlyMessage ||
          "Öğrenci kağıdı OCR metnine çevrilirken hata oluştu.",
      });
    }
  });

  // 2. Tekli Öğrenci Kağıdı Okuma Endpoint'i (ThinkingLevel.HIGH + Çift Katmanlı Denetim)
  app.post("/api/maarif/grade", async (req, res) => {
    try {
      const { rubric, studentPaper, options } = req.body as {
        rubric?: UniversalFilePayload | null;
        studentPaper?: UniversalFilePayload;
        options?: GradingOptions;
      };

      if (
        (!rubric && (!options?.scenarioQuestions || options.scenarioQuestions.length === 0)) ||
        !studentPaper
      ) {
        res.status(400).json({
          error: "Lütfen cevap anahtarı şablonunu ve öğrenci cevap kağıdını yükleyin.",
        });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(500).json({
          error:
            "GEMINI_API_KEY tanımlı değil. Lütfen Settings > Secrets panelinden API anahtarınızı kontrol edin.",
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      });

      const validated = await gradeSinglePaperWithGemini(ai, rubric, studentPaper, options, 0);
      res.json(validated);
    } catch (error: any) {
      const info = parseGeminiErrorInfo(error);
      console.error("Maarif grading error:", info.code, info.rawMessage);
      res.status(info.code).json({
        error: info.friendlyMessage || "Puanlama sırasında beklenmeyen bir hata oluştu.",
      });
    }
  });

  // 3. Token Tasarruflu Çoklu Öğrenci Kağıdı (Batch) Okuma Endpoint'i (ThinkingLevel.MEDIUM + Eksik Kağıt Kurtarma)
  app.post("/api/maarif/grade-batch", async (req, res) => {
    try {
      const { rubric, studentPapers, options } = req.body as {
        rubric?: UniversalFilePayload | null;
        studentPapers?: UniversalFilePayload[];
        options?: GradingOptions;
      };

      if (
        (!rubric && (!options?.scenarioQuestions || options.scenarioQuestions.length === 0)) ||
        !Array.isArray(studentPapers) ||
        studentPapers.length === 0
      ) {
        res.status(400).json({
          error: "Lütfen cevap anahtarı şablonunu ve en az bir öğrenci kağıdını yükleyin.",
        });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(500).json({
          error:
            "GEMINI_API_KEY tanımlı değil. Lütfen Settings > Secrets panelinden API anahtarınızı kontrol edin.",
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { "User-Agent": "aistudio-build" },
        },
      });

      const strictnessText = getStrictnessInstruction(options?.strictness);
      const subjectGuidance = getSubjectSpecificGuidance(options?.subjectName);
      const structuredScenarioBlock = formatStructuredScenario(options?.scenarioQuestions);
      const contextLine = [
        options?.subjectName ? `Ders: ${options.subjectName}` : "",
        options?.gradeLevel ? `Sınıf: ${options.gradeLevel}` : "",
        options?.examTerm ? `Dönem: ${options.examTerm}` : "",
        options?.scenarioNo ? `Senaryo: ${options.scenarioNo}` : "",
      ]
        .filter(Boolean)
        .join(" | ");

      const contents: any[] = [];
      if (rubric && !options?.useLockedTemplateOnly) {
        contents.push(...toGeminiPart(rubric, "EK CEVAP ANAHTARI BELGESİ"));
      }
      if (structuredScenarioBlock) {
        contents.push({ text: structuredScenarioBlock });
      }

      studentPapers.forEach((paper, idx) => {
        contents.push(
          ...toGeminiPart(paper, `ÖĞRENCİ KAĞIDI #${idx + 1} (paperIndex: ${idx})`)
        );
      });

      contents.push({
        text:
          buildCoreGradingPrompt(
            strictnessText,
            subjectGuidance,
            contextLine,
            studentPapers.length,
            options?.scenarioQuestions?.length
          ) +
          `\nYukarıdaki ${studentPapers.length} adet öğrenci kağıdının her birini kesinlikle atlamadan sırasıyla Cevap Anahtarı Şablonu formatına dönüştür; her sonuç nesnesinde ilgili kağıdın 'paperIndex' değerini (0..${studentPapers.length - 1}) döndür.`,
      });

      const response = await generateContentWithResilience(ai, {
        contents,
        config: {
          seed: 42,
          systemInstruction: MAARIF_SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              results: {
                type: Type.ARRAY,
                items: getGradedPaperSchema(),
              },
            },
            required: ["results"],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim());
      const rawList = Array.isArray(parsed.results) ? parsed.results : [];

      // paperIndex tabanlı 1-to-1 hizalama; paket yanıtında herhangi bir kağıt atlandıysa tekil derin okumayla kurtar
      const usedRawIndices = new Set<number>();
      const alignedResults: any[] = [];

      for (let idx = 0; idx < studentPapers.length; idx++) {
        let matchIdx = rawList.findIndex(
          (item: any, rIdx: number) =>
            !usedRawIndices.has(rIdx) && Number(item?.paperIndex) === idx
        );
        if (matchIdx === -1 && rawList.length === studentPapers.length && !usedRawIndices.has(idx)) {
          matchIdx = idx;
        }

        if (matchIdx !== -1) {
          usedRawIndices.add(matchIdx);
          const item = rawList[matchIdx];
          item.paperIndex = idx;
          alignedResults.push(normalizeAndValidateGradedPaper(item, options));
        } else {
          // Batch yanıtında atlanan kağıt için deterministik tekil derin okuma kurtarması
          const rescued = await gradeSinglePaperWithGemini(
            ai,
            rubric,
            studentPapers[idx],
            options,
            idx
          );
          alignedResults.push(rescued);
        }
      }

      res.json({ results: alignedResults });
    } catch (error: any) {
      const info = parseGeminiErrorInfo(error);
      console.error("Maarif batch grading error:", info.code, info.rawMessage);
      res.status(info.code).json({
        error: info.friendlyMessage || "Toplu kağıt okuma sırasında hata oluştu.",
      });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*all", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
