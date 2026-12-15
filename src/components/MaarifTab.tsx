import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  parseUniversalFile,
  UniversalFilePayload,
} from "../utils/universalFileParser";
import {
  gradeExamWithGemini,
  gradeExamBatchWithGemini,
  extractScenarioFromRubric,
  ocrStudentPaperWithGemini,
  parseDigitalTextToOcr,
  serializePreparedPaperToPayload,
  GradingResult,
  QuestionEvaluation,
  CriterionBreakdown,
  PreparedStudentPaper,
  OcrAnswerItem,
} from "../services/geminiGrader";
import {
  MEB_2026_2027_TABLES,
  MebDistributionTable,
  ScenarioQuestion,
  expandMebTableScenarioToQuestions,
  getAvailableMebSubjects,
  getAvailableMebGradesForSubject,
  parseUploadedMebXmlToTables,
  scenarioQuestionsToRubricText,
  generateSampleStudentPaperText,
} from "../utils/maarifScenarios";
import {
  exportStudentExcelReport,
  exportClassExcelReport,
  exportStudentPdfReport,
  exportClassPdfReport,
} from "../utils/maarifReportExporter";
import { Student } from "../types";
import { Icons } from "./Icons";

interface MaarifTabProps {
  schoolStudents: Student[];
  institutionName?: string;
  showAlert: (msg: string) => void;
  showConfirm: (msg: string, onConfirm: () => void) => void;
}

export const MaarifTab: React.FC<MaarifTabProps> = ({
  schoolStudents,
  institutionName = "EĞİTİM KURUMU",
  showAlert,
  showConfirm,
}) => {
  // Özel yüklenen XML tabloları (varsa MEB_2026_2027_TABLES ile birleşir)
  const [customXmlTables, setCustomXmlTables] = useState<MebDistributionTable[]>([]);

  const allMebTables = useMemo(
    () => [...customXmlTables, ...MEB_2026_2027_TABLES],
    [customXmlTables]
  );

  const availableSubjects = useMemo(() => {
    const base = getAvailableMebSubjects();
    const extra = customXmlTables
      .map((t) => t.subject)
      .filter((s) => !base.includes(s));
    return [...extra, ...base];
  }, [customXmlTables]);

  const [subjectName, setSubjectName] = useState<string>("Matematik");
  const [gradeLevel, setGradeLevel] = useState<string>("5. Sınıf");
  const [selectedScenarioCol, setSelectedScenarioCol] = useState<string>("D");
  const [examTerm, setExamTerm] = useState<string>("1. Dönem 1. Ortak Yazılı Sınav");
  const [scenarioNo, setScenarioNo] = useState<string>("Senaryo 1");
  const [examTitle, setExamTitle] = useState<string>(
    "5. Sınıf Matematik 1. Dönem 1. Ortak Yazılı Sınav - Senaryo 1"
  );
  const [strictness, setStrictness] = useState<"esnek" | "standart" | "titiz">("standart");

  // Seçili ders için mevcut sınıflar
  const availableTablesForSubject = useMemo(() => {
    const custom = customXmlTables.filter((t) => t.subject === subjectName);
    const official = getAvailableMebGradesForSubject(subjectName);
    return [...custom, ...official];
  }, [subjectName, customXmlTables]);

  // Seçili ders + sınıf için aktif MEB Konu Soru Dağılım Tablosu
  const activeMebTable = useMemo(() => {
    return (
      availableTablesForSubject.find((t) => t.grade === gradeLevel) ||
      availableTablesForSubject[0] ||
      allMebTables[0]
    );
  }, [availableTablesForSubject, gradeLevel, allMebTables]);

  const activeScenarioColMeta = useMemo(() => {
    if (!activeMebTable) return undefined;
    return (
      activeMebTable.scenarios.find((s) => s.col === selectedScenarioCol) ||
      activeMebTable.scenarios[0]
    );
  }, [activeMebTable, selectedScenarioCol]);

  const [scenarioQuestions, setScenarioQuestions] = useState<ScenarioQuestion[]>(() => {
    try {
      const saved = localStorage.getItem("omr_maarif_scenario_questions_v3");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    const defaultTable = MEB_2026_2027_TABLES[0];
    return expandMebTableScenarioToQuestions(defaultTable, "D");
  });

  // Cevap Anahtarı Hafıza Durumu: "draft_preview" (Önizleme / Onay Bekliyor) | "locked_in_memory" (Hafızaya Alındı)
  const [answerKeyStatus, setAnswerKeyStatus] = useState<
    "draft_preview" | "locked_in_memory"
  >(() => {
    try {
      const saved = localStorage.getItem("omr_maarif_answer_key_status_v1");
      if (saved === "draft_preview" || saved === "locked_in_memory") return saved;
    } catch {
      // ignore
    }
    return "locked_in_memory";
  });

  const [lockedAnswerKeyMeta, setLockedAnswerKeyMeta] = useState<{
    sourceName: string;
    lockedAt: string;
  }>(() => {
    try {
      const saved = localStorage.getItem("omr_maarif_answer_key_meta_v1");
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return {
      sourceName: "MEB 2026-2027 Standart Senaryo Şablonu",
      lockedAt: new Date().toLocaleTimeString("tr-TR", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };
  });

  const [rubricFile, setRubricFile] = useState<UniversalFilePayload | null>(() => {
    try {
      const saved = localStorage.getItem("omr_maarif_active_rubric");
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [preparedPapers, setPreparedPapers] = useState<PreparedStudentPaper[]>([]);
  const [editingOcrPaperId, setEditingOcrPaperId] = useState<string | null>(null);
  const [ocrModalDraft, setOcrModalDraft] = useState<{
    detectedStudentName: string;
    detectedStudentNumber: string;
    detectedClassName: string;
    answers: OcrAnswerItem[];
  } | null>(null);
  const [isPaperDragOver, setIsPaperDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [extractingScenario, setExtractingScenario] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [result, setResult] = useState<GradingResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Ana Görünüm: "evaluate" (Kağıt Oku) | "matrix" (Sonuç & Karne) | "history" (Sınıf Listesi)
  const [activeSubView, setActiveSubView] = useState<"evaluate" | "matrix" | "history">(
    "evaluate"
  );

  // Sınıf Listesi alt sekmesi: "students" | "outcomes" | "compare"
  const [classSubTab, setClassSubTab] = useState<"students" | "outcomes" | "compare">(
    "students"
  );

  // Modal içi sekme: "questions" (Senaryo Soruları & Rubrik) | "mebTable" (Resmi MEB Konu-Soru Dağılım Matrisi)
  const [scenarioModalTab, setScenarioModalTab] = useState<"questions" | "mebTable">(
    "questions"
  );

  // Soru kartlarında kapalı olan alt kriter detayları (varsayılan açık) ve inceleme filtresi
  const [collapsedQuestions, setCollapsedQuestions] = useState<Record<number, boolean>>({});
  const [showOnlyFlaggedQuestions, setShowOnlyFlaggedQuestions] = useState<boolean>(false);

  // Modallar
  const [showScenarioModal, setShowScenarioModal] = useState<boolean>(false);
  const [showPaperTextModal, setShowPaperTextModal] = useState<boolean>(false);
  const [manualPaperTitle, setManualPaperTitle] = useState("Ogrenci_Cevap_Kagidi.txt");
  const [manualPaperText, setManualPaperText] = useState("");

  // Kayıtlı Değerlendirme Geçmişi
  const [savedHistory, setSavedHistory] = useState<GradingResult[]>(() => {
    try {
      const raw = localStorage.getItem("omr_maarif_results_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  const [selectedStudentNo, setSelectedStudentNo] = useState<string>("");
  const [historySearch, setHistorySearch] = useState<string>("");
  const [historyClassFilter, setHistoryClassFilter] = useState<string>("ALL");
  const [compareIds, setCompareIds] = useState<[string, string]>(["", ""]);

  const rubricInputRef = useRef<HTMLInputElement>(null);
  const paperInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(
        "omr_maarif_scenario_questions_v3",
        JSON.stringify(scenarioQuestions)
      );
    } catch {
      // ignore
    }
  }, [scenarioQuestions]);

  useEffect(() => {
    try {
      localStorage.setItem("omr_maarif_answer_key_status_v1", answerKeyStatus);
      localStorage.setItem(
        "omr_maarif_answer_key_meta_v1",
        JSON.stringify(lockedAnswerKeyMeta)
      );
    } catch {
      // ignore
    }
  }, [answerKeyStatus, lockedAnswerKeyMeta]);

  useEffect(() => {
    try {
      if (rubricFile) {
        localStorage.setItem("omr_maarif_active_rubric", JSON.stringify(rubricFile));
      } else {
        localStorage.removeItem("omr_maarif_active_rubric");
      }
    } catch {
      // ignore
    }
  }, [rubricFile]);

  useEffect(() => {
    try {
      localStorage.setItem("omr_maarif_results_v1", JSON.stringify(savedHistory));
    } catch (e) {
      console.warn("Maarif history save error:", e);
    }
  }, [savedHistory]);

  // MEB Tablosu + Senaryo Sütunu seçildiğinde soruları otomatik yapılandır
  const applyMebTableScenario = (
    table: MebDistributionTable,
    colLetter: string,
    asDraft = false
  ) => {
    const sc =
      table.scenarios.find((s) => s.col === colLetter) || table.scenarios[0];
    if (!sc) return;

    const expanded = expandMebTableScenarioToQuestions(table, sc.col);
    const title = `${table.grade} ${table.subject} ${sc.examTerm} - ${sc.scenarioName}`;

    setSubjectName(table.subject);
    setGradeLevel(table.grade);
    setSelectedScenarioCol(sc.col);
    setExamTerm(sc.examTerm);
    setScenarioNo(sc.scenarioName);
    setExamTitle(title);
    setScenarioQuestions(expanded);
    if (asDraft) {
      setAnswerKeyStatus("draft_preview");
    } else {
      setAnswerKeyStatus("locked_in_memory");
      setLockedAnswerKeyMeta({
        sourceName: `${table.grade} ${table.subject} (${sc.scenarioName})`,
        lockedAt: new Date().toLocaleTimeString("tr-TR", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      });
    }
    setError(null);
  };

  const handleSubjectSelect = (newSubject: string) => {
    const tables = [
      ...customXmlTables.filter((t) => t.subject === newSubject),
      ...getAvailableMebGradesForSubject(newSubject),
    ];
    const firstTable = tables[0];
    if (firstTable && firstTable.scenarios[0]) {
      applyMebTableScenario(firstTable, firstTable.scenarios[0].col);
    } else {
      setSubjectName(newSubject);
    }
  };

  const handleGradeSelect = (newGrade: string) => {
    const table = availableTablesForSubject.find((t) => t.grade === newGrade);
    if (table && table.scenarios[0]) {
      applyMebTableScenario(table, table.scenarios[0].col);
    } else {
      setGradeLevel(newGrade);
    }
  };

  const handleScenarioColSelect = (newCol: string) => {
    if (activeMebTable) {
      applyMebTableScenario(activeMebTable, newCol);
    }
  };

  const handleApproveAndLockAnswerKey = () => {
    setAnswerKeyStatus("locked_in_memory");
    setLockedAnswerKeyMeta({
      sourceName: rubricFile
        ? rubricFile.fileName
        : `${gradeLevel} ${subjectName} (${scenarioNo})`,
      lockedAt: new Date().toLocaleTimeString("tr-TR", {
        hour: "2-digit",
        minute: "2-digit",
      }),
    });
  };

  const ocrSummary = useMemo(() => {
    const total = preparedPapers.length;
    let readyCount = 0;
    let processingCount = 0;
    let errorCount = 0;
    preparedPapers.forEach((p) => {
      if (p.ocrStatus === "ready") readyCount += 1;
      else if (p.ocrStatus === "error") errorCount += 1;
      else processingCount += 1;
    });
    return {
      total,
      readyCount,
      processingCount,
      errorCount,
      allReady: total > 0 && readyCount === total,
    };
  }, [preparedPapers]);

  const editingOcrPaper = useMemo(
    () => preparedPapers.find((p) => p.id === editingOcrPaperId) || null,
    [preparedPapers, editingOcrPaperId]
  );

  const createPaperId = () =>
    `paper_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const prepareSinglePaperOcr = async (
    paperId: string,
    file: UniversalFilePayload,
    syncModalIfOpen = false
  ) => {
    const questionNos = scenarioQuestions.map((q) => q.questionNo);

    // Dijital metin dosyaları (TXT, DOCX, manuel giriş) sıfır token harcayarak anında OCR yapısına ayrıştırılır
    if (file.mode === "text") {
      const localOcr = parseDigitalTextToOcr(file, questionNos);
      setPreparedPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? {
                ...p,
                ocrStatus: "ready",
                ocrSource: "local_text",
                ocrError: undefined,
                detectedStudentName: localOcr.detectedStudentName,
                detectedStudentNumber: localOcr.detectedStudentNumber,
                detectedClassName: localOcr.detectedClassName,
                answers: localOcr.answers,
              }
            : p
        )
      );
      if (syncModalIfOpen) {
        setOcrModalDraft({
          detectedStudentName: localOcr.detectedStudentName,
          detectedStudentNumber: localOcr.detectedStudentNumber,
          detectedClassName: localOcr.detectedClassName,
          answers: localOcr.answers.map((a) => ({ ...a })),
        });
      }
      return;
    }

    // Taranmış görsel / PDF için hafif OCR endpoint'i (/api/maarif/ocr-paper)
    setPreparedPapers((prev) =>
      prev.map((p) =>
        p.id === paperId
          ? { ...p, ocrStatus: "processing", ocrError: undefined }
          : p
      )
    );

    try {
      const ocrRes = await ocrStudentPaperWithGemini(file, {
        questionNos,
        subjectName,
      });
      setPreparedPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? {
                ...p,
                ocrStatus: "ready",
                ocrSource: "gemini_ocr",
                ocrError: undefined,
                detectedStudentName:
                  ocrRes.detectedStudentName ||
                  file.fileName.replace(/\.[^.]+$/, ""),
                detectedStudentNumber: ocrRes.detectedStudentNumber || "",
                detectedClassName: ocrRes.detectedClassName || "",
                answers: Array.isArray(ocrRes.answers) ? ocrRes.answers : [],
              }
            : p
        )
      );
      if (syncModalIfOpen) {
        setOcrModalDraft({
          detectedStudentName:
            ocrRes.detectedStudentName || file.fileName.replace(/\.[^.]+$/, ""),
          detectedStudentNumber: ocrRes.detectedStudentNumber || "",
          detectedClassName: ocrRes.detectedClassName || "",
          answers: (Array.isArray(ocrRes.answers) ? ocrRes.answers : []).map(
            (a) => ({ ...a })
          ),
        });
      }
    } catch (err: any) {
      setPreparedPapers((prev) =>
        prev.map((p) =>
          p.id === paperId
            ? {
                ...p,
                ocrStatus: "error",
                ocrError:
                  err?.message || "OCR metnine çevrilirken bir hata oluştu.",
              }
            : p
        )
      );
    }
  };

  const handleLoadSampleStudentPaper = () => {
    const sampleText = generateSampleStudentPaperText(
      subjectName,
      gradeLevel,
      scenarioNo,
      scenarioQuestions
    );
    const sampleFile: UniversalFilePayload = {
      fileName: `Ornek_${gradeLevel.replace(/\s+/g, "")}_${subjectName.replace(/\s+/g, "")}_Kagidi.txt`,
      mode: "text",
      extractedText: sampleText,
    };
    const questionNos = scenarioQuestions.map((q) => q.questionNo);
    const parsedOcr = parseDigitalTextToOcr(sampleFile, questionNos);
    setPreparedPapers([
      {
        id: createPaperId(),
        file: sampleFile,
        ocrStatus: "ready",
        ocrSource: "local_text",
        detectedStudentName: parsedOcr.detectedStudentName,
        detectedStudentNumber: parsedOcr.detectedStudentNumber,
        detectedClassName: parsedOcr.detectedClassName,
        answers: parsedOcr.answers,
      },
    ]);
    setError(null);
  };

  const scenarioSummary = useMemo(() => {
    let basicCount = 0;
    let basicPoints = 0;
    let complexCount = 0;
    let complexPoints = 0;

    scenarioQuestions.forEach((q) => {
      const pts = Number(q.maxScore) || 0;
      if (String(q.cognitiveLevel).includes("Karmaşık")) {
        complexCount += 1;
        complexPoints += pts;
      } else {
        basicCount += 1;
        basicPoints += pts;
      }
    });

    return {
      totalQuestions: scenarioQuestions.length,
      totalPoints: basicPoints + complexPoints,
      basicCount,
      basicPoints,
      complexCount,
      complexPoints,
    };
  }, [scenarioQuestions]);

  const convertUploadedAnswerKeyToDraft = async (parsedFile: UniversalFilePayload) => {
    setExtractingScenario(true);
    setError(null);
    try {
      const extracted = await extractScenarioFromRubric(parsedFile, {
        preserveExactRubric: true,
      });
      if (extracted.subjectName) setSubjectName(extracted.subjectName);
      if (extracted.gradeLevel) setGradeLevel(extracted.gradeLevel);
      if (extracted.examTerm) setExamTerm(extracted.examTerm);
      if (extracted.scenarioNo) setScenarioNo(extracted.scenarioNo);
      if (extracted.title) setExamTitle(extracted.title);
      if (Array.isArray(extracted.questions) && extracted.questions.length > 0) {
        const formatted: ScenarioQuestion[] = extracted.questions.map((q, idx) => ({
          questionNo: q.questionNo || idx + 1,
          theme: q.theme || "Yüklenen Rubrik",
          topic: q.topic || "",
          learningOutcomeCode: q.learningOutcomeCode || `S.${idx + 1}`,
          learningOutcome: q.learningOutcome || `Soru ${idx + 1}`,
          processComponent: q.processComponent || "Çözümleme",
          cognitiveLevel: String(q.cognitiveLevel || "").includes("Karmaşık")
            ? "Karmaşık Bilişsel Süreçler"
            : "Basit Bilişsel Süreçler",
          maxScore: Number(q.maxScore) || 20,
          expectedAnswer: q.expectedAnswer || "",
          attentionPoints: Array.isArray(q.attentionPoints)
            ? q.attentionPoints.map((a) => String(a || "").trim()).filter(Boolean)
            : [],
          criteria: Array.isArray(q.criteria)
            ? q.criteria.map((c, cIdx) => ({
                id: `q${idx + 1}-c${cIdx + 1}`,
                description: c.description || "",
                points: Number(c.points) || 5,
              }))
            : [],
        }));
        setScenarioQuestions(formatted);
        // Öğretmenin önizleme yapıp onaylaması için draft_preview moduna al
        setAnswerKeyStatus("draft_preview");
      }
    } catch (err: any) {
      setError(
        err?.message || "Puanlı cevap anahtarı şablona dönüştürülürken hata oluştu."
      );
    } finally {
      setExtractingScenario(false);
    }
  };

  const handleRubricUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const parsed = await parseUniversalFile(file);
      setRubricFile(parsed);

      // Eğer yüklenen dosya bir MEB XML Konu Soru Dağılım Tablosu ise doğrudan tabloları ayrıştır ve önizlemeye al
      if (parsed.rawXml) {
        const xmlTables = parseUploadedMebXmlToTables(parsed.rawXml, parsed.fileName);
        if (xmlTables.length > 0) {
          setCustomXmlTables((prev) => [...xmlTables, ...prev]);
          applyMebTableScenario(xmlTables[0], xmlTables[0].scenarios[0].col, true);
        }
      } else {
        // Puanlı cevap anahtarı (PDF, Görsel, Word, Excel, TXT) yüklendiğinde otomatik şablona çevirip önizleme göster
        await convertUploadedAnswerKeyToDraft(parsed);
      }
    } catch (err: any) {
      setError(err?.message || "Cevap anahtarı dosyası okunurken hata oluştu.");
    } finally {
      e.target.value = "";
    }
  };

  const handleExtractScenarioFromRubric = async () => {
    if (!rubricFile) {
      showAlert("Önce bir puanlı cevap anahtarı dosyası yükleyin.");
      return;
    }
    await convertUploadedAnswerKeyToDraft(rubricFile);
  };

  const processPaperFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    try {
      const questionNos = scenarioQuestions.map((q) => q.questionNo);
      const newEntries: PreparedStudentPaper[] = [];
      const scannedToOcr: { id: string; file: UniversalFilePayload }[] = [];

      for (let i = 0; i < files.length; i++) {
        const parsed = await parseUniversalFile(files[i]);
        const id = createPaperId();

        if (parsed.mode === "text") {
          const localOcr = parseDigitalTextToOcr(parsed, questionNos);
          newEntries.push({
            id,
            file: parsed,
            ocrStatus: "ready",
            ocrSource: "local_text",
            detectedStudentName: localOcr.detectedStudentName,
            detectedStudentNumber: localOcr.detectedStudentNumber,
            detectedClassName: localOcr.detectedClassName,
            answers: localOcr.answers,
          });
        } else {
          newEntries.push({
            id,
            file: parsed,
            ocrStatus: "processing",
            detectedStudentName: parsed.fileName.replace(/\.[^.]+$/, ""),
            detectedStudentNumber: "",
            detectedClassName: "",
            answers: [],
          });
          scannedToOcr.push({ id, file: parsed });
        }
      }

      setPreparedPapers((prev) => [...prev, ...newEntries]);

      // Taranmış görsel/PDF kağıtları sırayla hafif OCR servisinden geçir
      for (const item of scannedToOcr) {
        await prepareSinglePaperOcr(item.id, item.file);
      }
    } catch (err: any) {
      setError(err?.message || "Öğrenci kağıdı okunurken hata oluştu.");
    }
  };

  const handlePaperUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    await processPaperFiles(e.target.files);
    e.target.value = "";
  };

  const handlePaperDrop = async (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsPaperDragOver(false);
    await processPaperFiles(e.dataTransfer.files);
  };

  const handleRemovePaperById = (paperId: string) => {
    setPreparedPapers((prev) => prev.filter((p) => p.id !== paperId));
    if (editingOcrPaperId === paperId) {
      setEditingOcrPaperId(null);
      setOcrModalDraft(null);
    }
  };

  const handleOpenOcrPreview = (paper: PreparedStudentPaper) => {
    const questionNos = scenarioQuestions.map((q) => q.questionNo);
    const existingMap = new Map<number, OcrAnswerItem>();
    (paper.answers || []).forEach((a) => existingMap.set(a.questionNo, a));

    const targetNos =
      questionNos.length > 0
        ? questionNos
        : paper.answers.length > 0
        ? paper.answers.map((a) => a.questionNo)
        : [1];

    const normalizedAnswers: OcrAnswerItem[] = targetNos.map((qNo) => {
      const found = existingMap.get(qNo);
      return found
        ? { ...found }
        : {
            questionNo: qNo,
            transcribedText: "",
            ocrConfidence: "Yüksek",
            ocrUncertaintyReason: "",
          };
    });

    setEditingOcrPaperId(paper.id);
    setOcrModalDraft({
      detectedStudentName: paper.detectedStudentName || "",
      detectedStudentNumber: paper.detectedStudentNumber || "",
      detectedClassName: paper.detectedClassName || "",
      answers: normalizedAnswers,
    });
  };

  const handleSaveOcrDraft = () => {
    if (!editingOcrPaperId || !ocrModalDraft) return;
    setPreparedPapers((prev) =>
      prev.map((p) =>
        p.id === editingOcrPaperId
          ? {
              ...p,
              ocrStatus: "ready",
              ocrSource: "teacher_edited",
              ocrError: undefined,
              detectedStudentName:
                ocrModalDraft.detectedStudentName.trim() ||
                p.file.fileName.replace(/\.[^.]+$/, ""),
              detectedStudentNumber: ocrModalDraft.detectedStudentNumber.trim(),
              detectedClassName: ocrModalDraft.detectedClassName.trim(),
              answers: ocrModalDraft.answers.map((a) => ({
                ...a,
                transcribedText: a.transcribedText.trim() || "Boş bırakılmış.",
                ocrConfidence: "Yüksek",
                ocrUncertaintyReason: "",
              })),
            }
          : p
      )
    );
    setEditingOcrPaperId(null);
    setOcrModalDraft(null);
  };

  const handleRetryOcrPaper = async (paperId: string) => {
    const target = preparedPapers.find((p) => p.id === paperId);
    if (!target) return;
    await prepareSinglePaperOcr(
      target.id,
      target.file,
      editingOcrPaperId === paperId
    );
  };

  const handleSaveManualPaper = () => {
    if (!manualPaperText.trim()) {
      showAlert("Lütfen öğrenci cevap metnini girin.");
      return;
    }
    const manualFile: UniversalFilePayload = {
      fileName: manualPaperTitle.trim() || "Manuel_Ogrenci_Kagidi.txt",
      mode: "text",
      extractedText: manualPaperText,
    };
    const questionNos = scenarioQuestions.map((q) => q.questionNo);
    const localOcr = parseDigitalTextToOcr(manualFile, questionNos);
    setPreparedPapers((prev) => [
      ...prev,
      {
        id: createPaperId(),
        file: manualFile,
        ocrStatus: "ready",
        ocrSource: "local_text",
        detectedStudentName: localOcr.detectedStudentName,
        detectedStudentNumber: localOcr.detectedStudentNumber,
        detectedClassName: localOcr.detectedClassName,
        answers: localOcr.answers,
      },
    ]);
    setManualPaperText("");
    setShowPaperTextModal(false);
  };

  const handleUpdateScenarioQuestion = (
    qIdx: number,
    updates: Partial<ScenarioQuestion>
  ) => {
    setScenarioQuestions((prev) =>
      prev.map((q, i) => (i === qIdx ? { ...q, ...updates } : q))
    );
  };

  const handleAddScenarioQuestion = () => {
    const nextNo = scenarioQuestions.length + 1;
    setScenarioQuestions((prev) => [
      ...prev,
      {
        questionNo: nextNo,
        theme: "Yeni Öğrenme Alanı",
        topic: "",
        learningOutcomeCode: `Ç.${nextNo}`,
        learningOutcome: "Öğrenme çıktısı tanımını girin",
        processComponent: "Çözümleme ve Yorumlama",
        cognitiveLevel: "Basit Bilişsel Süreçler",
        maxScore: 20,
        expectedAnswer: "Beklenen ideal cevabı girin",
        criteria: [
          {
            id: `q${nextNo}-c1`,
            description: "1. kabul kriteri / değerlendirme basamağı",
            points: 10,
          },
          {
            id: `q${nextNo}-c2`,
            description: "2. kabul kriteri / değerlendirme basamağı",
            points: 10,
          },
        ],
      },
    ]);
  };

  const handleRemoveScenarioQuestion = (qIdx: number) => {
    if (scenarioQuestions.length <= 1) {
      showAlert("Cevap anahtarı şablonunda en az 1 soru bulunmalıdır.");
      return;
    }
    setScenarioQuestions((prev) =>
      prev
        .filter((_, i) => i !== qIdx)
        .map((q, idx) => ({ ...q, questionNo: idx + 1 }))
    );
  };

  const enrichGradedPaper = (
    graded: GradingResult,
    sourcePaper?: PreparedStudentPaper
  ): GradingResult => {
    let finalStudentName =
      graded.studentName || sourcePaper?.detectedStudentName || "Öğrenci";
    let finalStudentNo =
      graded.studentNumber || sourcePaper?.detectedStudentNumber || "";
    let finalClass = graded.className || sourcePaper?.detectedClassName || "";

    if (selectedStudentNo && preparedPapers.length === 1) {
      const matched = schoolStudents.find((s) => s.no === selectedStudentNo);
      if (matched) {
        finalStudentName = matched.name;
        finalStudentNo = matched.no;
        finalClass = `${matched.classStr}-${matched.sectionStr}`;
      }
    } else if (finalStudentNo && schoolStudents.length > 0) {
      const matched = schoolStudents.find(
        (s) => s.no.trim() === String(finalStudentNo).trim()
      );
      if (matched) {
        finalStudentName = matched.name;
        finalClass = `${matched.classStr}-${matched.sectionStr}`;
      }
    }

    const questions = Array.isArray(graded.questions) ? graded.questions : [];
    const computedMax =
      questions.reduce((acc, q) => acc + (Number(q.maxScore) || 0), 0) ||
      graded.maxTotalScore ||
      100;
    const computedTotal = questions.reduce(
      (acc, q) => acc + (Number(q.awardedScore) || 0),
      0
    );

    return {
      ...graded,
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      gradedAt: new Date().toLocaleString("tr-TR"),
      strictness,
      subjectName: graded.subjectName || subjectName,
      gradeLevel: graded.gradeLevel || gradeLevel,
      examTerm: graded.examTerm || examTerm,
      scenarioNo: graded.scenarioNo || scenarioNo,
      examTitle: graded.examTitle || examTitle,
      studentName: finalStudentName,
      studentNumber: finalStudentNo,
      className: finalClass,
      totalScore: computedTotal,
      maxTotalScore: computedMax,
      questions,
    };
  };

  const handleRunGrading = async () => {
    if (scenarioQuestions.length === 0) {
      setError("Lütfen önce sol bölümden puanlı cevap anahtarını yükleyin veya MEB senaryosu seçin.");
      return;
    }
    if (answerKeyStatus === "draft_preview") {
      setError(
        "Lütfen sol bölümde önizlemesi gösterilen cevap anahtarı şablonunu 'Onayla ve Hafızaya Al' butonuyla onaylayın."
      );
      return;
    }
    if (preparedPapers.length === 0) {
      setError("Lütfen sağ bölümden taranmış öğrenci cevap kağıdını yükleyin.");
      return;
    }
    if (ocrSummary.processingCount > 0) {
      setError(
        "Öğrenci kağıtlarının OCR metnine çevrilmesi devam ediyor. Hazırlık tamamlandığında puanlamayı başlatabilirsiniz."
      );
      return;
    }
    if (ocrSummary.errorCount > 0) {
      setError(
        "OCR okuması başarısız olan kağıt(lar) var. Lütfen 'Tekrar Oku' butonuna basın veya hatalı kağıdı listeden kaldırın."
      );
      return;
    }

    setError(null);
    setLoading(true);
    setBatchProgress({ current: 0, total: preparedPapers.length });

    try {
      const newlyGraded: GradingResult[] = [];
      // Minimum Token Mimarisi: Adım 02'de hazırlanıp doğrulanan OCR metinleri saf metin (mode: "text") olarak
      // 3'erli paketler halinde kilitli rubrik şablonuyla karşılaştırılır (görsel tekrar gönderilmez).
      const BATCH_SIZE = 3;
      for (let i = 0; i < preparedPapers.length; i += BATCH_SIZE) {
        const chunkPapers = preparedPapers.slice(i, i + BATCH_SIZE);
        const textPayloads = chunkPapers.map((p) =>
          serializePreparedPaperToPayload(p)
        );
        setBatchProgress({
          current: Math.min(preparedPapers.length, i + chunkPapers.length),
          total: preparedPapers.length,
        });

        const gradedList =
          textPayloads.length === 1
            ? [
                await gradeExamWithGemini(null, textPayloads[0], {
                  strictness,
                  subjectName,
                  gradeLevel,
                  examTerm,
                  scenarioNo,
                  examTitle,
                  scenarioQuestions,
                  useLockedTemplateOnly: true,
                }),
              ]
            : await gradeExamBatchWithGemini(null, textPayloads, {
                strictness,
                subjectName,
                gradeLevel,
                examTerm,
                scenarioNo,
                examTitle,
                scenarioQuestions,
                useLockedTemplateOnly: true,
              });

        gradedList.forEach((graded, idx) => {
          newlyGraded.push(enrichGradedPaper(graded, chunkPapers[idx]));
        });
      }

      if (newlyGraded.length > 0) {
        setShowOnlyFlaggedQuestions(false);
        setCollapsedQuestions({});
        setResult(newlyGraded[newlyGraded.length - 1]);
        setSavedHistory((prev) => [...newlyGraded.reverse(), ...prev]);
        setActiveSubView("matrix");
      }
    } catch (err: any) {
      setError(err?.message || "Puanlama sırasında hata oluştu.");
    } finally {
      setLoading(false);
      setBatchProgress(null);
    }
  };

  const handleQuestionScoreChange = (questionNo: number, newScore: number) => {
    if (!result) return;
    const updatedQuestions: QuestionEvaluation[] = result.questions.map((q) => {
      if (q.questionNo === questionNo) {
        const clamped = Math.max(0, Math.min(q.maxScore, Number(newScore) || 0));
        return { ...q, awardedScore: clamped };
      }
      return q;
    });
    const newTotal = updatedQuestions.reduce(
      (sum, q) => sum + (Number(q.awardedScore) || 0),
      0
    );
    const nextApproved = Array.from(
      new Set([...(result.approvedQuestionNos || []), questionNo])
    );
    const updatedResult: GradingResult = {
      ...result,
      questions: updatedQuestions,
      totalScore: newTotal,
      approvedQuestionNos: nextApproved,
    };
    setResult(updatedResult);
    if (updatedResult.id) {
      setSavedHistory((prev) =>
        prev.map((item) => (item.id === updatedResult.id ? updatedResult : item))
      );
    }
  };

  const handleCriterionScoreChange = (
    questionNo: number,
    criterionIdx: number,
    newEarned: number
  ) => {
    if (!result) return;
    const updatedQuestions: QuestionEvaluation[] = result.questions.map((q) => {
      if (q.questionNo !== questionNo || !q.criteriaBreakdown) return q;
      const updatedBreakdown: CriterionBreakdown[] = q.criteriaBreakdown.map(
        (cb, idx) => {
          if (idx !== criterionIdx) return cb;
          const clamped = Math.max(
            0,
            Math.min(cb.maxPoints || 100, Number(newEarned) || 0)
          );
          const status =
            clamped >= (cb.maxPoints || 1)
              ? "tam"
              : clamped > 0
              ? "kismi"
              : "eksik";
          return { ...cb, earnedPoints: clamped, status };
        }
      );
      const qAwarded = Math.min(
        q.maxScore,
        updatedBreakdown.reduce(
          (acc, cb) => acc + (Number(cb.earnedPoints) || 0),
          0
        )
      );
      return {
        ...q,
        criteriaBreakdown: updatedBreakdown,
        awardedScore: qAwarded,
      };
    });

    const newTotal = updatedQuestions.reduce(
      (sum, q) => sum + (Number(q.awardedScore) || 0),
      0
    );
    const nextApproved = Array.from(
      new Set([...(result.approvedQuestionNos || []), questionNo])
    );
    const updatedResult: GradingResult = {
      ...result,
      questions: updatedQuestions,
      totalScore: newTotal,
      approvedQuestionNos: nextApproved,
    };
    setResult(updatedResult);
    if (updatedResult.id) {
      setSavedHistory((prev) =>
        prev.map((item) => (item.id === updatedResult.id ? updatedResult : item))
      );
    }
  };

  const isQuestionFlaggedForAudit = (q: QuestionEvaluation) =>
    q.ocrConfidence === "Düşük" ||
    q.ocrConfidence === "Orta" ||
    q.autoRepaired === true ||
    (Array.isArray(q.auditFlags) && q.auditFlags.length > 0);

  const handleApproveQuestionReading = (questionNo: number) => {
    if (!result) return;
    const nextApproved = Array.from(
      new Set([...(result.approvedQuestionNos || []), questionNo])
    );
    const updatedResult: GradingResult = {
      ...result,
      approvedQuestionNos: nextApproved,
    };
    setResult(updatedResult);
    if (updatedResult.id) {
      setSavedHistory((prev) =>
        prev.map((item) => (item.id === updatedResult.id ? updatedResult : item))
      );
    }
  };

  const handleApproveAllReadings = () => {
    if (!result) return;
    const allNos = result.questions.map((q) => q.questionNo);
    const nextApproved = Array.from(
      new Set([...(result.approvedQuestionNos || []), ...allNos])
    );
    const updatedResult: GradingResult = {
      ...result,
      approvedQuestionNos: nextApproved,
    };
    setResult(updatedResult);
    setShowOnlyFlaggedQuestions(false);
    if (updatedResult.id) {
      setSavedHistory((prev) =>
        prev.map((item) => (item.id === updatedResult.id ? updatedResult : item))
      );
    }
  };

  const handleDeleteHistoryItem = (id?: string) => {
    if (!id) return;
    showConfirm(
      "Bu öğrenci değerlendirme kaydını silmek istediğinize emin misiniz?",
      () => {
        setSavedHistory((prev) => prev.filter((item) => item.id !== id));
        if (result?.id === id) {
          setResult(null);
        }
      }
    );
  };

  const handleClearAllHistory = () => {
    if (savedHistory.length === 0) return;
    showConfirm(
      `Kayıtlı tüm (${savedHistory.length} adet) Maarif yazılı değerlendirme geçmişini silmek istediğinize emin misiniz?`,
      () => {
        setSavedHistory([]);
        setResult(null);
      }
    );
  };

  const toggleQuestionExpand = (qNo: number) => {
    setCollapsedQuestions((prev) => ({ ...prev, [qNo]: !prev[qNo] }));
  };

  const activeStudentCognitiveStats = useMemo(() => {
    if (!result)
      return { basicEarned: 0, basicMax: 0, complexEarned: 0, complexMax: 0 };
    let basicEarned = 0;
    let basicMax = 0;
    let complexEarned = 0;
    let complexMax = 0;
    result.questions.forEach((q) => {
      if (String(q.cognitiveLevel || "").includes("Karmaşık")) {
        complexEarned += Number(q.awardedScore) || 0;
        complexMax += Number(q.maxScore) || 0;
      } else {
        basicEarned += Number(q.awardedScore) || 0;
        basicMax += Number(q.maxScore) || 0;
      }
    });
    return { basicEarned, basicMax, complexEarned, complexMax };
  }, [result]);

  const totalMaxScore = result
    ? result.maxTotalScore ||
      result.questions.reduce((acc, q) => acc + (Number(q.maxScore) || 0), 0) ||
      100
    : 100;
  const totalPct =
    result && totalMaxScore > 0
      ? Math.round((result.totalScore / totalMaxScore) * 100)
      : 0;

  const activeReviewStats = useMemo(() => {
    if (!result) {
      return { flaggedCount: 0, pendingCount: 0, repairedCount: 0, approvedSet: new Set<number>() };
    }
    const approvedSet = new Set<number>(result.approvedQuestionNos || []);
    let flaggedCount = 0;
    let pendingCount = 0;
    let repairedCount = 0;
    result.questions.forEach((q) => {
      const flagged =
        q.ocrConfidence === "Düşük" ||
        q.ocrConfidence === "Orta" ||
        q.autoRepaired === true ||
        (Array.isArray(q.auditFlags) && q.auditFlags.length > 0);
      if (q.autoRepaired) repairedCount += 1;
      if (flagged) {
        flaggedCount += 1;
        if (!approvedSet.has(q.questionNo)) {
          pendingCount += 1;
        }
      }
    });
    return { flaggedCount, pendingCount, repairedCount, approvedSet };
  }, [result]);

  const classAnalytics = useMemo(() => {
    const filtered = savedHistory.filter((item) => {
      const matchesClass =
        historyClassFilter === "ALL" ||
        (item.className || "").toLowerCase() ===
          historyClassFilter.toLowerCase();
      const matchesSearch =
        !historySearch ||
        (item.studentName || "")
          .toLowerCase()
          .includes(historySearch.toLowerCase()) ||
        (item.studentNumber || "")
          .toLowerCase()
          .includes(historySearch.toLowerCase());
      return matchesClass && matchesSearch;
    });

    const uniqueClasses = Array.from(
      new Set(savedHistory.map((h) => h.className).filter(Boolean))
    ) as string[];

    const scores = filtered.map((h) => Number(h.totalScore) || 0);
    const avgScore =
      scores.length > 0
        ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1))
        : 0;
    const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
    const minScore = scores.length > 0 ? Math.min(...scores) : 0;
    const passCount = scores.filter((s) => s >= 50).length;
    const passRate =
      scores.length > 0 ? Math.round((passCount / scores.length) * 100) : 0;

    const qMap = new Map<
      number,
      {
        questionNo: number;
        learningOutcomeCode: string;
        learningOutcome: string;
        processComponent: string;
        cognitiveLevel: string;
        maxScore: number;
        sumScore: number;
        count: number;
        fullCount: number;
        partialCount: number;
        zeroCount: number;
      }
    >();

    filtered.forEach((h) => {
      (h.questions || []).forEach((q) => {
        const cur = qMap.get(q.questionNo) || {
          questionNo: q.questionNo,
          learningOutcomeCode: q.learningOutcomeCode || `Ç.${q.questionNo}`,
          learningOutcome: q.learningOutcome || `Soru ${q.questionNo}`,
          processComponent: q.processComponent || "Çözümleme",
          cognitiveLevel: q.cognitiveLevel || "Basit Bilişsel Süreçler",
          maxScore: q.maxScore || 0,
          sumScore: 0,
          count: 0,
          fullCount: 0,
          partialCount: 0,
          zeroCount: 0,
        };
        const sc = Number(q.awardedScore) || 0;
        cur.sumScore += sc;
        cur.count += 1;
        if (sc >= cur.maxScore && cur.maxScore > 0) cur.fullCount += 1;
        else if (sc > 0) cur.partialCount += 1;
        else cur.zeroCount += 1;
        qMap.set(q.questionNo, cur);
      });
    });

    const outcomes = Array.from(qMap.values())
      .sort((a, b) => a.questionNo - b.questionNo)
      .map((o) => {
        const avg = o.count > 0 ? Number((o.sumScore / o.count).toFixed(1)) : 0;
        const pct = o.maxScore > 0 ? Math.round((avg / o.maxScore) * 100) : 0;
        return { ...o, avg, pct };
      });

    return {
      filtered,
      uniqueClasses,
      avgScore,
      maxScore,
      minScore,
      passRate,
      outcomes,
    };
  }, [savedHistory, historySearch, historyClassFilter]);

  const comparedStudentA = useMemo(
    () => savedHistory.find((s) => s.id === compareIds[0]) || null,
    [savedHistory, compareIds]
  );
  const comparedStudentB = useMemo(
    () => savedHistory.find((s) => s.id === compareIds[1]) || null,
    [savedHistory, compareIds]
  );

  return (
    <div className="max-w-[1220px] mx-auto space-y-4 sm:space-y-6">
      {/* MODAL 1: MEB 2026-2027 KONU SORU DAĞILIM TABLOSU & ORTAK YAZILI SENARYOSU MODALI */}
      {showScenarioModal && (
        <div
          className="fixed inset-0 z-[9995] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowScenarioModal(false)}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-200 max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  MEB 2026-2027 Konu Soru Dağılım Tablosu & Senaryo Yapılandırma
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {subjectName} · {gradeLevel} · {examTerm} · {scenarioNo} ({scenarioSummary.totalQuestions} Soru · {scenarioSummary.totalPoints} Puan)
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setScenarioModalTab("questions")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      scenarioModalTab === "questions"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Senaryo Soruları ({scenarioQuestions.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setScenarioModalTab("mebTable")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      scenarioModalTab === "mebTable"
                        ? "bg-white text-indigo-700 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Resmi MEB Dağılım Tablosu
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowScenarioModal(false)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <Icons.X />
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 custom-scrollbar">
              {/* Üst Filtre: Ders -> Sınıf -> Ortak Yazılı Senaryosu */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Ders (MEB 2026-2027 Branşları)
                  </label>
                  <select
                    value={subjectName}
                    onChange={(e) => handleSubjectSelect(e.target.value)}
                    className="w-full text-xs px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-indigo-500 outline-none font-semibold text-slate-900"
                  >
                    {availableSubjects.map((subj) => (
                      <option key={subj} value={subj}>
                        {subj}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Sınıf Düzeyi
                  </label>
                  <select
                    value={activeMebTable?.grade || gradeLevel}
                    onChange={(e) => handleGradeSelect(e.target.value)}
                    className="w-full text-xs px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-indigo-500 outline-none font-semibold text-slate-900"
                  >
                    {availableTablesForSubject.map((t) => (
                      <option key={t.id} value={t.grade}>
                        {t.grade} ({t.outcomes.length} Kazanım)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    1. Dönem Ortak Yazılı & Senaryo
                  </label>
                  <select
                    value={activeScenarioColMeta?.col || selectedScenarioCol}
                    onChange={(e) => handleScenarioColSelect(e.target.value)}
                    className="w-full text-xs px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-indigo-500 outline-none font-semibold text-indigo-700"
                  >
                    {(activeMebTable?.scenarios || []).map((sc) => (
                      <option key={sc.col} value={sc.col}>
                        {sc.examTerm.replace("Ortak Yazılı Sınav", "Yazılı")} — {sc.scenarioName} ({sc.totalQuestions} Soru)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {scenarioModalTab === "mebTable" && activeMebTable ? (
                /* RESMİ MEB 2026-2027 KONU SORU DAĞILIM TABLOSU MATRİSİ */
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs bg-indigo-50/70 border border-indigo-100 p-3 rounded-xl">
                    <div>
                      <strong className="text-indigo-950">
                        {activeMebTable.grade} {activeMebTable.subject} Konu Soru Dağılım Tablosu
                      </strong>
                      <span className="text-indigo-700 ml-2">
                        ({activeMebTable.outcomes.length} Öğrenme Çıktısı / Kazanım · {activeMebTable.scenarios.length} Senaryo Sütunu)
                      </span>
                    </div>
                    <span className="text-[11px] text-indigo-700 font-medium">
                      Sütun başlığına tıklayarak ilgili senaryoyu aktif edebilirsiniz
                    </span>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-700">
                          <th className="py-2.5 px-3 min-w-[140px]">Ünite / Tema</th>
                          <th className="py-2.5 px-3 min-w-[260px]">Öğrenme Çıktısı / Kazanım</th>
                          {activeMebTable.scenarios.map((sc) => {
                            const isSelected = sc.col === activeScenarioColMeta?.col;
                            const shortTerm = sc.examTerm.includes("2.") ? "2.Yazılı" : "1.Yazılı";
                            return (
                              <th
                                key={sc.col}
                                onClick={() => handleScenarioColSelect(sc.col)}
                                className={`py-2 px-2 text-center cursor-pointer transition-colors whitespace-nowrap ${
                                  isSelected
                                    ? "bg-indigo-600 text-white"
                                    : "hover:bg-indigo-50 text-slate-700"
                                }`}
                                title={`${sc.examTerm} - ${sc.scenarioName} uygulamak için tıklayın`}
                              >
                                <div className="text-[10px] opacity-80">{shortTerm}</div>
                                <div>{sc.scenarioName.replace("Senaryo ", "S.")}</div>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activeMebTable.outcomes.map((o, idx) => (
                          <tr key={idx} className="hover:bg-slate-50/80">
                            <td className="py-2 px-3 text-[11px] font-medium text-slate-600">
                              <div>{o.theme}</div>
                              {o.topic && (
                                <div className="text-[10px] text-slate-400 mt-0.5">{o.topic}</div>
                              )}
                            </td>
                            <td className="py-2 px-3">
                              <span className="font-mono font-bold text-indigo-700 mr-1.5">
                                {o.code}
                              </span>
                              <span className="text-slate-800">{o.text}</span>
                            </td>
                            {activeMebTable.scenarios.map((sc) => {
                              const count = o.counts[sc.col];
                              const isSelected = sc.col === activeScenarioColMeta?.col;
                              return (
                                <td
                                  key={sc.col}
                                  className={`py-2 px-2 text-center font-mono font-bold tabular-nums ${
                                    isSelected
                                      ? count && count > 0
                                        ? "bg-indigo-50 text-indigo-700"
                                        : "bg-indigo-50/30 text-slate-300"
                                      : count && count > 0
                                      ? "text-slate-900"
                                      : "text-slate-300"
                                  }`}
                                >
                                  {count === -1 ? "ÜG" : count && count > 0 ? count : "-"}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                /* AKTİF SENARYO SORULARI VE RUBRİK KRİTERLERİ DÜZENLEME LİSTESİ */
                <div className="space-y-3">
                  {scenarioQuestions.map((q, qIdx) => (
                    <div
                      key={qIdx}
                      className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <div className="sm:col-span-3 flex items-center gap-1.5">
                          <span className="text-xs font-bold text-slate-900 tabular-nums shrink-0">
                            S.{q.questionNo}
                          </span>
                          <input
                            type="text"
                            value={q.learningOutcomeCode}
                            onChange={(e) =>
                              handleUpdateScenarioQuestion(qIdx, {
                                learningOutcomeCode: e.target.value,
                              })
                            }
                            placeholder="MAT.5.3.1"
                            className="w-full text-xs px-2 py-1.5 rounded-lg border border-slate-300 bg-white font-mono font-bold text-indigo-700"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <input
                            type="text"
                            value={q.learningOutcome}
                            onChange={(e) =>
                              handleUpdateScenarioQuestion(qIdx, {
                                learningOutcome: e.target.value,
                              })
                            }
                            placeholder="Öğrenme çıktısı tanımı..."
                            className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <select
                            value={q.cognitiveLevel}
                            onChange={(e) =>
                              handleUpdateScenarioQuestion(qIdx, {
                                cognitiveLevel: e.target
                                  .value as ScenarioQuestion["cognitiveLevel"],
                              })
                            }
                            className="w-full text-xs px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700"
                          >
                            <option value="Basit Bilişsel Süreçler">Basit Bilişsel</option>
                            <option value="Karmaşık Bilişsel Süreçler">Karmaşık Bilişsel</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2 flex items-center justify-end gap-1.5">
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={q.maxScore}
                            onChange={(e) =>
                              handleUpdateScenarioQuestion(qIdx, {
                                maxScore: Number(e.target.value) || 0,
                              })
                            }
                            className="w-14 text-xs px-2 py-1.5 rounded-lg border border-slate-300 bg-white font-bold text-center tabular-nums"
                          />
                          <span className="text-xs text-slate-500">p</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveScenarioQuestion(qIdx)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Soruyu Sil"
                          >
                            <Icons.Trash />
                          </button>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                        <span>
                          <strong>Ünite/Tema:</strong> {q.theme}
                        </span>
                        {q.processComponent && (
                          <span>
                            · <strong>Süreç:</strong> {q.processComponent}
                          </span>
                        )}
                      </div>

                      <input
                        type="text"
                        value={q.expectedAnswer}
                        onChange={(e) =>
                          handleUpdateScenarioQuestion(qIdx, {
                            expectedAnswer: e.target.value,
                          })
                        }
                        placeholder="Beklenen ideal cevap çerçevesi..."
                        className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700"
                      />

                      <input
                        type="text"
                        value={(q.attentionPoints || []).join("; ")}
                        onChange={(e) =>
                          handleUpdateScenarioQuestion(qIdx, {
                            attentionPoints: e.target.value
                              .split(";")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                        placeholder="Okurken dikkat edilecek kurallar (noktalı virgülle ayırın, örn: Birim yazılmazsa 2p kır)..."
                        className="w-full text-[11px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleAddScenarioQuestion}
                className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Icons.Plus />
                <span>Soru Ekle</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  handleApproveAndLockAnswerKey();
                  setShowScenarioModal(false);
                }}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                Şablonu Onayla, Hafızaya Al ve Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: MANUEL ÖĞRENCİ CEVAP METNİ MODALI */}
      {showPaperTextModal && (
        <div
          className="fixed inset-0 z-[9995] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowPaperTextModal(false)}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-2xl shadow-xl border border-slate-200 max-w-xl w-full p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Öğrenci Cevap Metni Gir
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Öğrencinin açık uçlu sorulara verdiği yanıtları metin olarak yapıştırabilirsiniz.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPaperTextModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <Icons.X />
              </button>
            </div>

            <div className="space-y-3">
              <input
                type="text"
                value={manualPaperTitle}
                onChange={(e) => setManualPaperTitle(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:border-indigo-500 outline-none"
                placeholder="Örn: Ahmet_Yilmaz_6A_Cevap_Kagidi.txt"
              />
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-slate-700">
                    Cevap Metni
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setManualPaperText(
                        generateSampleStudentPaperText(
                          subjectName,
                          gradeLevel,
                          scenarioNo,
                          scenarioQuestions
                        )
                      )
                    }
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 cursor-pointer"
                  >
                    Seçili Senaryoya Uygun Örnek Cevap Doldur
                  </button>
                </div>
                <textarea
                  rows={9}
                  value={manualPaperText}
                  onChange={(e) => setManualPaperText(e.target.value)}
                  placeholder="Öğrenci Adı: ...&#10;Cevap 1: ...&#10;Cevap 2: ..."
                  className="w-full p-3 text-xs rounded-xl border border-slate-200 focus:border-indigo-500 outline-none font-mono leading-relaxed"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowPaperTextModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 cursor-pointer"
              >
                Vazgeç
              </button>
              <button
                type="button"
                onClick={handleSaveManualPaper}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 cursor-pointer"
              >
                Kağıdı Ekle
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: ÖĞRENCİ KAĞIDI OCR ÖNİZLEME VE DÜZENLEME MODALI */}
      {editingOcrPaper && ocrModalDraft && (
        <div
          className="fixed inset-0 z-[9995] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => {
            setEditingOcrPaperId(null);
            setOcrModalDraft(null);
          }}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-200 max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900 truncate">
                  OCR Metni Önizleme ve Düzenleme
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {editingOcrPaper.file.fileName} ·{" "}
                  {editingOcrPaper.ocrSource === "teacher_edited"
                    ? "Öğretmen Tarafından Doğrulandı"
                    : editingOcrPaper.ocrSource === "local_text"
                    ? "Dijital Metin (0 Token)"
                    : "Otomatik OCR Deşifresi"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingOcrPaperId(null);
                  setOcrModalDraft(null);
                }}
                className="min-w-[40px] min-h-[40px] rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center cursor-pointer shrink-0"
                aria-label="Kapat"
              >
                <Icons.X />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1 custom-scrollbar">
              {/* Öğrenci Kimlik Bilgileri */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Öğrenci Adı Soyadı
                  </label>
                  <input
                    type="text"
                    value={ocrModalDraft.detectedStudentName}
                    onChange={(e) =>
                      setOcrModalDraft((prev) =>
                        prev ? { ...prev, detectedStudentName: e.target.value } : prev
                      )
                    }
                    placeholder="Örn: Ayşe Demir"
                    className="w-full min-h-[38px] text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-semibold outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Okul / Öğrenci No
                  </label>
                  <input
                    type="text"
                    value={ocrModalDraft.detectedStudentNumber}
                    onChange={(e) =>
                      setOcrModalDraft((prev) =>
                        prev ? { ...prev, detectedStudentNumber: e.target.value } : prev
                      )
                    }
                    placeholder="Örn: 412"
                    className="w-full min-h-[38px] text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-mono font-semibold outline-none focus:border-indigo-500 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Sınıf / Şube
                  </label>
                  <input
                    type="text"
                    value={ocrModalDraft.detectedClassName}
                    onChange={(e) =>
                      setOcrModalDraft((prev) =>
                        prev ? { ...prev, detectedClassName: e.target.value } : prev
                      )
                    }
                    placeholder="Örn: 5-A"
                    className="w-full min-h-[38px] text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-900 font-semibold outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Soru Bazlı OCR Metinleri */}
              <div className="space-y-3">
                {ocrModalDraft.answers.map((ans, aIdx) => (
                  <div
                    key={ans.questionNo}
                    className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-900 font-mono tabular-nums">
                        Soru {ans.questionNo} Cevabı
                      </span>
                      <span
                        className={`text-[11px] font-semibold ${
                          ans.ocrConfidence === "Düşük"
                            ? "text-rose-700"
                            : ans.ocrConfidence === "Orta"
                            ? "text-amber-700"
                            : "text-emerald-700"
                        }`}
                      >
                        OCR Güveni: {ans.ocrConfidence || "Yüksek"}
                      </span>
                    </div>
                    {ans.ocrUncertaintyReason && (
                      <p className="text-[11px] text-amber-800 bg-amber-50/80 px-2.5 py-1.5 rounded-lg border border-amber-200/80">
                        {ans.ocrUncertaintyReason}
                      </p>
                    )}
                    <textarea
                      rows={3}
                      value={ans.transcribedText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOcrModalDraft((prev) => {
                          if (!prev) return prev;
                          const nextAnswers = prev.answers.map((item, idx) =>
                            idx === aIdx ? { ...item, transcribedText: val } : item
                          );
                          return { ...prev, answers: nextAnswers };
                        });
                      }}
                      placeholder={`Soru ${ans.questionNo} için öğrencinin yazdığı metin ve işlem adımları...`}
                      className="w-full p-2.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-800 font-mono leading-relaxed outline-none focus:border-indigo-500"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <div>
                {editingOcrPaper.file.mode === "inlineData" && (
                  <button
                    type="button"
                    disabled={editingOcrPaper.ocrStatus === "processing"}
                    onClick={() => handleRetryOcrPaper(editingOcrPaper.id)}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-white ring-1 ring-slate-200 hover:bg-slate-100 disabled:opacity-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Icons.FlipCamera />
                    <span>
                      {editingOcrPaper.ocrStatus === "processing"
                        ? "Yeniden Okunuyor..."
                        : "Yeniden OCR Oku"}
                    </span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={() => {
                    setEditingOcrPaperId(null);
                    setOcrModalDraft(null);
                  }}
                  className="min-h-[42px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 bg-white ring-1 ring-slate-200 hover:bg-slate-100 cursor-pointer"
                >
                  Vazgeç
                </button>
                <button
                  type="button"
                  onClick={handleSaveOcrDraft}
                  className="min-h-[42px] px-5 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 cursor-pointer flex items-center gap-1.5"
                >
                  <Icons.CheckCircle />
                  <span>OCR Metnini Kaydet</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ÜST BAR: MİMARİ ÇALIŞMA ALANI BAŞLIĞI VE DOKUNMATİK SEKME GEÇİŞİ */}
      <div className="pb-3.5 sm:pb-4 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-end justify-between gap-3.5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h1 className="text-lg sm:text-2xl font-extrabold tracking-tight text-slate-900">
              Maarif Açık Uçlu Değerlendirme
            </h1>
            <span className="hidden sm:inline text-xs font-semibold text-indigo-600">
              MEB 2026–2027
            </span>
          </div>
          <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="font-semibold text-slate-800">{subjectName}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>{gradeLevel}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>{examTerm.replace("Ortak Yazılı Sınav", "Yazılı")}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-medium text-slate-700">{scenarioNo}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="font-mono font-semibold text-slate-800 tabular-nums">
              {scenarioSummary.totalQuestions} Soru · {scenarioSummary.totalPoints}p
            </span>
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Maarif Alt Görünümleri"
          className="grid grid-cols-3 lg:inline-flex items-center gap-1 p-1 bg-slate-200/65 rounded-xl shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSubView === "evaluate"}
            onClick={() => setActiveSubView("evaluate")}
            className={`min-h-[44px] sm:min-h-[38px] px-3 sm:px-4 py-1.5 text-xs rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap text-center active:scale-[0.98] ${
              activeSubView === "evaluate"
                ? "bg-white text-slate-900 font-bold shadow-xs ring-1 ring-slate-900/5"
                : "text-slate-600 font-semibold hover:text-slate-900"
            }`}
          >
            Kağıt Oku
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubView === "matrix"}
            onClick={() => setActiveSubView("matrix")}
            className={`min-h-[44px] sm:min-h-[38px] px-3 sm:px-4 py-1.5 text-xs rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap text-center tabular-nums active:scale-[0.98] ${
              activeSubView === "matrix"
                ? "bg-white text-slate-900 font-bold shadow-xs ring-1 ring-slate-900/5"
                : "text-slate-600 font-semibold hover:text-slate-900"
            }`}
          >
            {result ? `Karne (${result.totalScore}p)` : "Sonuç"}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubView === "history"}
            onClick={() => setActiveSubView("history")}
            className={`min-h-[44px] sm:min-h-[38px] px-3 sm:px-4 py-1.5 text-xs rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap text-center tabular-nums active:scale-[0.98] ${
              activeSubView === "history"
                ? "bg-white text-slate-900 font-bold shadow-xs ring-1 ring-slate-900/5"
                : "text-slate-600 font-semibold hover:text-slate-900"
            }`}
          >
            Sınıf ({savedHistory.length})
          </button>
        </div>
      </div>

      {/* SEKME 1: KAĞIT OKU (3 ADIMLI MODERN MİMARİ ÇALIŞMA ALANI) */}
      {activeSubView === "evaluate" && (
        <div className="space-y-4 sm:space-y-5">
          {/* Adım 01 ve Adım 02: Eşit Yükseklikli İki Sütunlu Masaüstü / Akışkan Mobil Yerleşim */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5 items-stretch">
            {/* SOL KART: 01. PUANLI CEVAP ANAHTARI ŞABLONU */}
            <div className="bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col justify-between overflow-hidden">
              <div className="p-4 sm:p-6 space-y-4 flex-1 flex flex-col">
                {/* Üst Başlık ve Hızlı Düzenle Aksiyonu */}
                <div className="flex items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      aria-hidden="true"
                      className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-mono font-bold shrink-0 tabular-nums transition-colors ${
                        answerKeyStatus === "locked_in_memory"
                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80"
                          : "bg-amber-50 text-amber-700 ring-1 ring-amber-200/80"
                      }`}
                    >
                      01
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-[15px] sm:text-base font-bold text-slate-950 tracking-[-0.015em] truncate">
                        Cevap Anahtarı Şablonu
                      </h2>
                      <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                        <span
                          className={`font-semibold inline-flex items-center gap-1 ${
                            answerKeyStatus === "locked_in_memory"
                              ? "text-emerald-700"
                              : "text-amber-700"
                          }`}
                        >
                          {answerKeyStatus === "locked_in_memory" ? (
                            <Icons.CheckCircle />
                          ) : (
                            <Icons.AlertCircle />
                          )}
                          <span>
                            {answerKeyStatus === "locked_in_memory"
                              ? "Hafızada Aktif"
                              : "Onay Bekliyor"}
                          </span>
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="font-mono font-medium tabular-nums text-slate-600">
                          {scenarioSummary.totalQuestions} Soru · {scenarioSummary.totalPoints}p
                        </span>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setScenarioModalTab("questions");
                      setShowScenarioModal(true);
                    }}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    <Icons.Sliders />
                    <span>Düzenle</span>
                  </button>
                </div>

                {/* Puanlı Cevap Anahtarı Dosya Yükleme Alanı */}
                <div className="flex flex-col xs:flex-row sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    ref={rubricInputRef}
                    type="file"
                    accept=".pdf,.xlsx,.xls,.csv,.docx,.txt,.xml,image/*"
                    onChange={handleRubricUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => rubricInputRef.current?.click()}
                    disabled={extractingScenario}
                    className="flex-1 min-h-[46px] py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white text-xs sm:text-[13px] font-semibold flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer active:scale-[0.99] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
                  >
                    <Icons.Upload />
                    <span>
                      {extractingScenario
                        ? "Rubrik Çözümleniyor..."
                        : "Cevap Anahtarı Yükle"}
                    </span>
                    {!extractingScenario && (
                      <span className="hidden sm:inline text-[11px] font-normal text-slate-300">
                        PDF · Görsel · Word
                      </span>
                    )}
                  </button>
                  {rubricFile && !rubricFile.rawXml && (
                    <button
                      type="button"
                      onClick={handleExtractScenarioFromRubric}
                      disabled={extractingScenario}
                      className="min-h-[46px] py-2 px-3.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.98]"
                      title="Cevap anahtarını yeniden şablona dönüştür"
                    >
                      <Icons.FlipCamera />
                      <span>Yeniden Çözümle</span>
                    </button>
                  )}
                </div>

                {/* MEB 2026-2027 Hazır Senaryo Seçici */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-3 border-t border-slate-100">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Branş
                    </label>
                    <select
                      value={subjectName}
                      onChange={(e) => handleSubjectSelect(e.target.value)}
                      className="w-full min-h-[44px] sm:min-h-[40px] text-xs px-2.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 hover:border-slate-300 focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 outline-none font-semibold text-slate-900 transition-all"
                    >
                      {availableSubjects.map((subj) => (
                        <option key={subj} value={subj}>
                          {subj}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Sınıf Düzeyi
                    </label>
                    <select
                      value={activeMebTable?.grade || gradeLevel}
                      onChange={(e) => handleGradeSelect(e.target.value)}
                      className="w-full min-h-[44px] sm:min-h-[40px] text-xs px-2.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 hover:border-slate-300 focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 outline-none font-semibold text-slate-900 transition-all"
                    >
                      {availableTablesForSubject.map((t) => (
                        <option key={t.id} value={t.grade}>
                          {t.grade}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      MEB Senaryosu
                    </label>
                    <select
                      value={activeScenarioColMeta?.col || selectedScenarioCol}
                      onChange={(e) => handleScenarioColSelect(e.target.value)}
                      className="w-full min-h-[44px] sm:min-h-[40px] text-xs px-2.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 hover:border-slate-300 focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 outline-none font-semibold text-indigo-700 transition-all"
                    >
                      {(activeMebTable?.scenarios || []).map((sc) => {
                        const shortExam = sc.examTerm.includes("2.")
                          ? "1.Dönem 2.Yazılı"
                          : "1.Dönem 1.Yazılı";
                        return (
                          <option key={sc.col} value={sc.col}>
                            {shortExam} · {sc.scenarioName} ({sc.totalQuestions}S)
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {/* CEVAP ANAHTARI ÖNİZLEME VEYA HAFIZADA KİLİTLİ ŞABLON LİSTESİ */}
                {answerKeyStatus === "draft_preview" ? (
                  <div className="flex-1 p-3.5 sm:p-4 rounded-xl bg-amber-50/70 border border-amber-200/80 space-y-3 flex flex-col justify-between">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-amber-950 truncate">
                          Rubrik Öğrenildi · Onay Bekliyor
                        </span>
                        <span className="font-mono font-bold text-amber-900 tabular-nums shrink-0">
                          {scenarioSummary.totalQuestions} Soru · {scenarioSummary.totalPoints}p
                        </span>
                      </div>
                      <p className="text-[11px] text-amber-900/85 leading-relaxed">
                        Yüklenen rubrikteki soru puanları, alt kriterler ve okuma kuralları birebir çıkarıldı. Onayladığınızda hafızaya kilitlenir.
                      </p>
                      <div className="divide-y divide-amber-200/65 max-h-52 overflow-y-auto pr-1 custom-scrollbar">
                        {scenarioQuestions.map((q, qIdx) => (
                          <div
                            key={q.questionNo}
                            className="py-2.5 first:pt-1 last:pb-0.5 text-[11px] space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 truncate">
                                <span className="font-mono font-bold tabular-nums">S.{q.questionNo}</span> · [{q.learningOutcomeCode}] {q.learningOutcome}
                              </span>
                              <div className="flex items-center gap-1 shrink-0">
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  value={q.maxScore}
                                  onChange={(e) =>
                                    handleUpdateScenarioQuestion(qIdx, {
                                      maxScore: Number(e.target.value) || 0,
                                    })
                                  }
                                  className="w-12 min-h-[34px] px-1.5 py-0.5 text-center font-mono font-bold text-indigo-700 border border-amber-300 rounded-lg bg-white tabular-nums outline-none focus:border-indigo-500"
                                />
                                <span className="text-slate-500 font-semibold">p</span>
                              </div>
                            </div>
                            <div className="text-slate-600 truncate">
                              <strong className="text-slate-800">Cevap:</strong> {q.expectedAnswer}
                            </div>
                            {q.criteria && q.criteria.length > 0 && (
                              <div className="text-[10.5px] text-slate-600 leading-snug">
                                <strong className="text-slate-700">Kriterler:</strong>{" "}
                                {q.criteria
                                  .map((c) => `${c.description} (${c.points}p)`)
                                  .join(" · ")}
                              </div>
                            )}
                            {q.attentionPoints && q.attentionPoints.length > 0 && (
                              <div className="text-[10.5px] text-amber-900 leading-snug">
                                <strong>Dikkat:</strong> {q.attentionPoints.join(" · ")}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleApproveAndLockAnswerKey}
                        className="flex-1 min-h-[46px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.98]"
                      >
                        <Icons.CheckCircle />
                        <span>Onayla ve Hafızaya Al</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setScenarioModalTab("questions");
                          setShowScenarioModal(true);
                        }}
                        className="min-h-[46px] py-2.5 px-4 rounded-xl bg-white border border-amber-300/80 hover:bg-amber-100/60 text-amber-950 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
                      >
                        Detaylı İncele
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 pt-3 border-t border-slate-100 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          {lockedAnswerKeyMeta.sourceName}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          Saat {lockedAnswerKeyMeta.lockedAt} kilitli · Puan ve kriterler birebir korunur
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAnswerKeyStatus("draft_preview")}
                        className="min-h-[38px] px-2.5 rounded-lg text-xs text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50/70 font-semibold shrink-0 cursor-pointer whitespace-nowrap transition-colors"
                      >
                        Önizle
                      </button>
                    </div>

                    <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto pr-1 custom-scrollbar">
                      {scenarioQuestions.map((q) => (
                        <div
                          key={q.questionNo}
                          className="py-2 first:pt-1 last:pb-0.5 hover:bg-slate-50/80 rounded-lg px-1.5 -mx-1.5 transition-colors space-y-0.5"
                        >
                          <div className="flex items-center justify-between text-xs text-slate-700 gap-2.5">
                            <span className="truncate text-[12px]">
                              <strong className="text-slate-900 font-mono tabular-nums">
                                S.{q.questionNo}
                              </strong>{" "}
                              <span className="font-mono font-semibold text-indigo-700 text-[11px]">
                                [{q.learningOutcomeCode}]
                              </span>{" "}
                              <span className="text-slate-700">
                                {q.expectedAnswer || q.learningOutcome}
                              </span>
                            </span>
                            <span className="font-mono font-bold text-slate-900 shrink-0 tabular-nums text-xs">
                              {q.maxScore}p
                            </span>
                          </div>
                          {((q.criteria && q.criteria.length > 0) ||
                            (q.attentionPoints && q.attentionPoints.length > 0)) && (
                            <div className="text-[11px] text-slate-500 truncate pl-0.5">
                              {q.criteria && q.criteria.length > 0 && (
                                <span className="tabular-nums">
                                  {q.criteria.length} alt kriter
                                </span>
                              )}
                              {q.criteria &&
                                q.criteria.length > 0 &&
                                q.attentionPoints &&
                                q.attentionPoints.length > 0 && (
                                  <span aria-hidden="true"> · </span>
                                )}
                              {q.attentionPoints && q.attentionPoints.length > 0 && (
                                <span className="text-slate-600">
                                  Dikkat: {q.attentionPoints[0]}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Kart Alt Çubuğu: Kaynak ve Dağılım Tablosu */}
              <div className="flex items-center justify-between gap-2 px-4 sm:px-6 py-3 bg-slate-50/60 border-t border-slate-100 text-[11px] text-slate-500">
                <span className="truncate font-medium">
                  {rubricFile
                    ? `Kaynak: ${rubricFile.fileName}`
                    : `MEB 2026–2027 · ${subjectName} · ${gradeLevel}`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setScenarioModalTab("mebTable");
                    setShowScenarioModal(true);
                  }}
                  className="min-h-[38px] px-2.5 rounded-lg text-indigo-600 hover:text-indigo-800 hover:bg-indigo-50/70 font-semibold shrink-0 cursor-pointer whitespace-nowrap flex items-center gap-1.5 transition-colors"
                >
                  <Icons.BookOpen />
                  <span>Dağılım Tablosu</span>
                </button>
              </div>
            </div>

            {/* SAĞ KART: 02. TARANMIŞ ÖĞRENCİ KAĞITLARI VE OTOMATİK OCR HAZIRLIĞI */}
            <div className="bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_2px_rgba(15,23,42,0.04)] flex flex-col justify-between overflow-hidden">
              <div className="p-4 sm:p-6 flex-1 flex flex-col gap-4">
                <div className="flex items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      aria-hidden="true"
                      className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-mono font-bold shrink-0 tabular-nums transition-colors ${
                        ocrSummary.allReady
                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80"
                          : preparedPapers.length > 0
                          ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/80"
                          : "bg-slate-100 text-slate-700 ring-1 ring-slate-200/80"
                      }`}
                    >
                      02
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-[15px] sm:text-base font-bold text-slate-950 tracking-[-0.015em] truncate">
                        Taranmış Öğrenci Kağıtları
                      </h2>
                      <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5">
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            ocrSummary.allReady ? "text-emerald-700" : "text-slate-700"
                          }`}
                        >
                          {ocrSummary.total > 0
                            ? `${ocrSummary.readyCount}/${ocrSummary.total} OCR Hazır`
                            : "0 Kağıt Yüklü"}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>
                          {ocrSummary.processingCount > 0
                            ? `${ocrSummary.processingCount} OCR çevriliyor`
                            : "Ön OCR ve karşılaştırma hazırlığı"}
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {preparedPapers.length === 0 ? (
                      <button
                        type="button"
                        onClick={handleLoadSampleStudentPaper}
                        className="min-h-[40px] px-3 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-xs text-slate-700 font-semibold cursor-pointer whitespace-nowrap transition-all active:scale-[0.98]"
                      >
                        Örnek Kağıt
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setPreparedPapers([]);
                          setEditingOcrPaperId(null);
                          setOcrModalDraft(null);
                        }}
                        className="min-h-[40px] px-3 rounded-xl bg-white border border-slate-200 hover:bg-rose-50 hover:border-rose-200 text-xs text-slate-600 hover:text-rose-700 font-semibold cursor-pointer whitespace-nowrap transition-all"
                      >
                        Temizle
                      </button>
                    )}
                  </div>
                </div>

                {/* Dosya Sürükle/Seç Alanı */}
                <label
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isPaperDragOver) setIsPaperDragOver(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsPaperDragOver(false);
                  }}
                  onDrop={handlePaperDrop}
                  className={`rounded-xl border border-dashed transition-all duration-150 cursor-pointer ${
                    preparedPapers.length === 0
                      ? "flex-1 flex flex-col items-center justify-center text-center p-6 sm:p-8 min-h-[212px] sm:min-h-[244px]"
                      : "block p-3.5"
                  } ${
                    isPaperDragOver
                      ? "border-indigo-500 bg-indigo-50/50 scale-[0.995]"
                      : "border-slate-300/90 hover:border-indigo-400 bg-slate-50/55 hover:bg-slate-50"
                  }`}
                >
                  {preparedPapers.length === 0 ? (
                    <div className="flex flex-col items-center gap-3.5 max-w-sm mx-auto">
                      <div className="w-12 h-12 rounded-2xl bg-white border border-slate-200/90 text-indigo-600 flex items-center justify-center shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
                        <Icons.Image />
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-sm font-bold text-slate-900 [text-wrap:balance]">
                          Öğrenci Kağıtlarını Seçin veya Buraya Bırakın
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          Yüklenen kağıtlar önce{" "}
                          <strong className="text-slate-700 font-semibold">OCR metnine</strong>{" "}
                          çevrilir; puanlama öncesi önizleyip düzenleyebilirsiniz.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] font-medium text-slate-500 pt-0.5">
                        <span>Otomatik OCR</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span>Önizle ve Düzenle</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-emerald-700 font-semibold">Minimum Token</span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-white border border-slate-200/80 text-indigo-600 flex items-center justify-center shrink-0">
                        <Icons.Plus />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">
                          Yeni Öğrenci Kağıdı Ekle
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                          Eklenen her kağıt otomatik OCR metnine çevrilir
                        </div>
                      </div>
                    </div>
                  )}
                  <input
                    ref={paperInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.xlsx,.xls,.csv,.docx,.txt,image/*"
                    onChange={handlePaperUpload}
                    className="hidden"
                  />
                </label>

                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handlePaperUpload}
                  className="hidden"
                />

                {/* Yüklenen Öğrenci Kağıtları OCR Kuyruğu */}
                {preparedPapers.length > 0 && (
                  <div className="flex-1 pt-2 border-t border-slate-100 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                      <span className="font-semibold text-slate-800 tabular-nums">
                        OCR Hazırlık Kuyruğu ({ocrSummary.readyCount}/{ocrSummary.total} Hazır)
                      </span>
                      <span className="text-emerald-700 font-semibold">
                        Adım 03'te saf OCR metni kullanılır
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto pr-1 custom-scrollbar">
                      {preparedPapers.map((paper, pIdx) => {
                        const isReady = paper.ocrStatus === "ready";
                        const isProcessing =
                          paper.ocrStatus === "processing" ||
                          paper.ocrStatus === "pending";
                        const isError = paper.ocrStatus === "error";
                        const nonEmptyAnswers = (paper.answers || []).filter(
                          (a) =>
                            a.transcribedText &&
                            a.transcribedText.trim() !== "" &&
                            a.transcribedText.trim() !== "Boş bırakılmış."
                        ).length;

                        return (
                          <div
                            key={paper.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 py-2.5 first:pt-1 last:pb-0.5 text-xs"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-mono text-[11px] font-bold text-slate-400 tabular-nums shrink-0">
                                  {String(pIdx + 1).padStart(2, "0")}
                                </span>
                                <span className="font-semibold text-slate-900 truncate">
                                  {paper.detectedStudentName || paper.file.fileName}
                                </span>
                                {paper.detectedStudentNumber && (
                                  <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                                    #{paper.detectedStudentNumber}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-6 text-[11px]">
                                {isProcessing && (
                                  <span className="text-indigo-700 font-semibold">
                                    OCR metnine çevriliyor...
                                  </span>
                                )}
                                {isReady && (
                                  <span className="text-emerald-700 font-semibold inline-flex items-center gap-1 tabular-nums">
                                    <Icons.CheckCircle />
                                    <span>
                                      {paper.ocrSource === "teacher_edited"
                                        ? `OCR Düzenlendi · ${nonEmptyAnswers}/${paper.answers.length} Soru`
                                        : paper.ocrSource === "local_text"
                                        ? `Dijital Metin (0 Token) · ${nonEmptyAnswers}/${paper.answers.length} Soru`
                                        : `OCR Hazır · ${nonEmptyAnswers}/${paper.answers.length} Soru`}
                                    </span>
                                  </span>
                                )}
                                {isError && (
                                  <span className="text-rose-700 font-semibold inline-flex items-center gap-1">
                                    <Icons.AlertCircle />
                                    <span className="truncate max-w-[220px]">
                                      {paper.ocrError || "OCR başarısız"}
                                    </span>
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0 pl-6 sm:pl-0">
                              {isReady && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenOcrPreview(paper)}
                                  className="min-h-[40px] px-3 rounded-xl bg-white border border-slate-200 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 text-slate-700 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  <Icons.Eye />
                                  <span>OCR Önizle</span>
                                </button>
                              )}
                              {isError && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryOcrPaper(paper.id)}
                                  className="min-h-[40px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                                >
                                  <Icons.FlipCamera />
                                  <span>Tekrar Oku</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleRemovePaperById(paper.id)}
                                className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 font-bold text-base flex items-center justify-center cursor-pointer transition-colors"
                                title="Kağıdı Kaldır"
                                aria-label={`${paper.file.fileName} dosyasını kaldır`}
                              >
                                ×
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Mobil ve Web Dostu Hızlı Kağıt Yükleme Alt Çubuğu */}
              <div className="grid grid-cols-3 gap-2 px-4 sm:px-6 py-3 bg-slate-50/60 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="min-h-[44px] py-2 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
                >
                  <Icons.Camera />
                  <span>Kamera</span>
                </button>
                <button
                  type="button"
                  onClick={() => paperInputRef.current?.click()}
                  className="min-h-[44px] py-2 px-2.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.98]"
                >
                  <Icons.Upload />
                  <span>Kağıt Yükle</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPaperTextModal(true)}
                  className="min-h-[44px] py-2 px-2.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.98]"
                >
                  <Icons.Edit />
                  <span>Metin Gir</span>
                </button>
              </div>
            </div>
          </div>

          {/* ADIM 03: ÖĞRENCİ EŞLEŞTİRME, KARŞILAŞTIRMA VE GEREKÇELİ PUANLAMA KONTROL ALANI */}
          <div className="bg-white rounded-2xl border border-slate-200/85 shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
            <div className="p-4 sm:p-6 space-y-4">
              {/* Üst Adım Başlığı ve Hazırlık Özeti */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3.5 border-b border-slate-100">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    aria-hidden="true"
                    className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-mono font-bold shrink-0 tabular-nums transition-colors ${
                      answerKeyStatus === "locked_in_memory" && ocrSummary.allReady
                        ? "bg-indigo-600 text-white"
                        : "bg-slate-100 text-slate-700 ring-1 ring-slate-200/80"
                    }`}
                  >
                    03
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-[15px] sm:text-base font-bold text-slate-950 tracking-[-0.015em] truncate">
                      Öğrenci Eşleştirme ve Gerekçeli Puanlama
                    </h2>
                    <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5 tabular-nums">
                      <span className="font-medium text-slate-700">
                        Kilitli Rubrik ({scenarioSummary.totalQuestions} Soru · {scenarioSummary.totalPoints}p)
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span
                        className={
                          ocrSummary.allReady
                            ? "font-semibold text-emerald-700"
                            : "font-medium text-slate-600"
                        }
                      >
                        {ocrSummary.readyCount}/{ocrSummary.total} Kağıt OCR Hazır
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-indigo-700 font-semibold">
                        Saf Metin Karşılaştırması
                      </span>
                    </p>
                  </div>
                </div>
                <div className="hidden sm:flex items-center gap-1.5 text-xs font-semibold shrink-0">
                  {answerKeyStatus === "locked_in_memory" && ocrSummary.allReady ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700">
                      <Icons.CheckCircle />
                      <span>Karşılaştırmaya Hazır</span>
                    </span>
                  ) : (
                    <span className="text-slate-500">
                      {answerKeyStatus === "draft_preview"
                        ? "Adım 01 onayı bekleniyor"
                        : ocrSummary.processingCount > 0
                        ? "OCR hazırlığı sürüyor"
                        : "Adım 02 kağıt bekleniyor"}
                    </span>
                  )}
                </div>
              </div>

              {/* Eşleştirme ve Ölçme Modu Kontrolleri */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:items-end">
                {/* Öğrenci Eşleştirme */}
                <div className="lg:col-span-5 space-y-1.5">
                  <label
                    htmlFor="maarif-student-select"
                    className="block text-[11px] font-semibold text-slate-500"
                  >
                    Öğrenci Eşleştirme
                  </label>
                  <select
                    id="maarif-student-select"
                    value={selectedStudentNo}
                    onChange={(e) => setSelectedStudentNo(e.target.value)}
                    className="w-full min-h-[46px] text-xs px-3 py-2 rounded-xl border border-slate-200 bg-slate-50/70 hover:border-slate-300 focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 text-slate-900 font-semibold outline-none transition-all"
                  >
                    <option value="">OCR Metninden Otomatik Eşleştir</option>
                    {schoolStudents.map((s) => (
                      <option key={s.no} value={s.no}>
                        {s.no} - {s.name} ({s.classStr}/{s.sectionStr})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Puanlama / Okuma Modu Seçici */}
                <div className="lg:col-span-7 space-y-1.5">
                  <span className="block text-[11px] font-semibold text-slate-500 lg:text-right">
                    Ölçme ve Karşılaştırma Modu
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Okuma Modu"
                    className="grid grid-cols-3 gap-1 p-1 bg-slate-100/90 border border-slate-200/70 rounded-xl w-full lg:max-w-md lg:ml-auto"
                  >
                    {(
                      [
                        { id: "esnek", title: "Esnek", sub: "Gidiş Yolu" },
                        { id: "standart", title: "Standart", sub: "Dengeli" },
                        { id: "titiz", title: "Katı", sub: "Tam Kriter" },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        role="radio"
                        aria-checked={strictness === mode.id}
                        onClick={() => setStrictness(mode.id)}
                        className={`min-h-[46px] sm:min-h-[44px] px-2 sm:px-3 py-1.5 rounded-lg transition-all duration-150 cursor-pointer flex flex-col items-center justify-center leading-tight active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                          strictness === mode.id
                            ? "bg-white text-slate-950 shadow-xs ring-1 ring-slate-900/5"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        <span
                          className={`text-xs font-bold whitespace-nowrap ${
                            strictness === mode.id ? "text-indigo-700" : ""
                          }`}
                        >
                          {mode.title}
                        </span>
                        <span
                          className={`text-[10px] font-medium whitespace-nowrap ${
                            strictness === mode.id ? "text-slate-600" : "text-slate-400"
                          }`}
                        >
                          {mode.sub}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Alt Kural Özeti ve Tek Odaklı Ana CTA Bandı */}
            <div className="px-4 sm:px-6 py-4 bg-slate-50/65 border-t border-slate-100 space-y-3.5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <strong className="text-slate-900 font-semibold">
                      {strictness === "esnek"
                        ? "Esnek Okuma Modu"
                        : strictness === "titiz"
                        ? "Katı Okuma Modu"
                        : "Standart Okuma Modu"}
                    </strong>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-semibold text-indigo-700">
                      Madde Madde Puan Gerekçelendirme
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
                    {strictness === "esnek"
                      ? "Farklı kelimelerle doğru açıklamalara ve doğru gidiş yoluna kısmi/tam puan verilir; her puanın nedeni raporda tek tek açıklanır."
                      : strictness === "titiz"
                      ? "Yüklenen rubrikteki kavramlar, birimler ve işlem adımları birebir aranır; kırılan her puanın gerekçesi raporda açıkça belirtilir."
                      : "Kilitli rubrikteki puan ve alt kriterler OCR metniyle karşılaştırılır; hangi puanın ne için verildiği soru bazında raporlanır."}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleRunGrading}
                  disabled={loading || ocrSummary.processingCount > 0}
                  className="w-full lg:w-auto lg:min-w-[350px] xl:min-w-[380px] shrink-0 min-h-[52px] py-3 px-5 sm:px-6 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-400 text-white font-semibold text-xs sm:text-sm transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer shadow-sm shadow-indigo-600/20 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
                >
                  <Icons.CheckCircle />
                  <span className="text-center leading-snug">
                    {loading
                      ? batchProgress && batchProgress.total > 1
                        ? `OCR Metinleri Puanlanıyor (${batchProgress.current}/${batchProgress.total})...`
                        : "Rubrik ile Karşılaştırılıp Puanlanıyor..."
                      : ocrSummary.processingCount > 0
                      ? `OCR Hazırlanıyor (${ocrSummary.readyCount}/${ocrSummary.total})...`
                      : answerKeyStatus === "draft_preview"
                      ? "Önce Cevap Anahtarını Onaylayın"
                      : preparedPapers.length > 1
                      ? `${preparedPapers.length} Kağıdı OCR Metniyle Karşılaştır ve Puanla`
                      : "OCR Metnini Karşılaştır ve Gerekçeli Puanla"}
                  </span>
                </button>
              </div>

              {error && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200/90 text-rose-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-start sm:items-center gap-2 min-w-0">
                    <span className="text-rose-600 mt-0.5 sm:mt-0 shrink-0">
                      <Icons.AlertCircle />
                    </span>
                    <span className="font-medium break-words leading-relaxed">{error}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    {ocrSummary.allReady && answerKeyStatus === "locked_in_memory" && !loading && (
                      <button
                        type="button"
                        onClick={handleRunGrading}
                        className="min-h-[40px] px-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold text-xs cursor-pointer whitespace-nowrap transition-colors"
                      >
                        Tekrar Dene
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setError(null)}
                      className="min-h-[40px] px-2.5 text-rose-700 hover:text-rose-900 font-semibold text-xs cursor-pointer shrink-0"
                    >
                      Kapat
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SEKME 2: SONUÇ & KARNE (HEM MOBİL KART HEM WEB UYUMLU SADE GÖRÜNÜM) */}
      {activeSubView === "matrix" && (
        <div className="space-y-4">
          {!result ? (
            <div className="bg-white p-8 sm:p-10 rounded-2xl border border-slate-200 text-center space-y-3">
              <p className="text-sm font-bold text-slate-800">
                Henüz değerlendirilmiş bir öğrenci kağıdı seçilmedi.
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                "Kağıt Oku" sekmesinden yeni bir kağıt okutabilir veya seçili MEB 2026-2027 senaryosu için örnek kağıt yükleyebilirsiniz.
              </p>
              <button
                type="button"
                onClick={() => {
                  handleLoadSampleStudentPaper();
                  setActiveSubView("evaluate");
                }}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer"
              >
                Seçili MEB Senaryosu İçin Örnek Kağıt Yükle
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Öğrenci Karne Özeti ve PDF / Excel Butonları */}
              <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                      <span className="font-semibold text-indigo-600">
                        {result.subjectName || subjectName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{result.gradeLevel || gradeLevel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{result.scenarioNo || scenarioNo}</span>
                      {result.strictness && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            Mod:{" "}
                            {result.strictness === "esnek"
                              ? "Esnek"
                              : result.strictness === "titiz"
                              ? "Katı"
                              : "Standart"}
                          </span>
                        </>
                      )}
                      {result.className && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Şube: {result.className}</span>
                        </>
                      )}
                      {result.studentNumber && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">No: {result.studentNumber}</span>
                        </>
                      )}
                    </div>
                    <h2 className="text-lg sm:text-xl font-black text-slate-900 mt-0.5">
                      {result.studentName}
                    </h2>
                  </div>

                  {/* PDF ve Excel İndirme Butonları */}
                  <div className="grid grid-cols-2 sm:flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => exportStudentPdfReport(result, institutionName)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Icons.Printer />
                      <span>PDF Karne İndir</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => exportStudentExcelReport(result, institutionName)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Icons.Download />
                      <span>Excel Tablo İndir</span>
                    </button>
                  </div>
                </div>

                {/* Kompakt Puan ve Bilişsel Süreç Kartları */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-100">
                    <div className="text-[11px] font-medium text-indigo-700">
                      Toplam Puan
                    </div>
                    <div className="text-xl font-black text-indigo-900 tabular-nums mt-0.5">
                      {result.totalScore} / {totalMaxScore}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-medium text-slate-500">
                      Başarı Oranı
                    </div>
                    <div className="text-xl font-black text-slate-900 tabular-nums mt-0.5">
                      %{totalPct}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-medium text-slate-500">
                      Basit Bilişsel
                    </div>
                    <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                      {activeStudentCognitiveStats.basicEarned} /{" "}
                      {activeStudentCognitiveStats.basicMax || "-"}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="text-[11px] font-medium text-slate-500">
                      Karmaşık Bilişsel
                    </div>
                    <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                      {activeStudentCognitiveStats.complexEarned} /{" "}
                      {activeStudentCognitiveStats.complexMax || "-"}
                    </div>
                  </div>
                </div>

                {/* Çift Katmanlı Muhakeme ve Öğretmen OCR İnceleme Durumu Şeridi */}
                {activeReviewStats.pendingCount > 0 ? (
                  <div className="p-3.5 rounded-xl bg-amber-50/75 ring-1 ring-amber-300/80 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5 text-xs min-w-0">
                      <span className="text-amber-700 mt-0.5 shrink-0">
                        <Icons.AlertCircle />
                      </span>
                      <div className="space-y-0.5 min-w-0">
                        <div className="font-bold text-amber-950 tabular-nums">
                          {activeReviewStats.pendingCount} Soru Öğretmen İncelemesi ve Onayı Bekliyor
                        </div>
                        <p className="text-[11px] text-amber-900/90 leading-relaxed">
                          Düşük/orta OCR güvenine sahip veya çift katmanlı denetim motoru tarafından otomatik düzeltilen soruları kontrol edip "Okumayı Onayla" butonuna basın.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowOnlyFlaggedQuestions((prev) => !prev)}
                        className={`min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                          showOnlyFlaggedQuestions
                            ? "bg-amber-900 text-white"
                            : "bg-white ring-1 ring-amber-300 text-amber-950 hover:bg-amber-100/70"
                        }`}
                      >
                        <Icons.Filter />
                        <span className="tabular-nums">
                          {showOnlyFlaggedQuestions
                            ? `Tüm Soruları Göster (${result.questions.length})`
                            : `İnceleme Bekleyenler (${activeReviewStats.pendingCount})`}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={handleApproveAllReadings}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Icons.CheckCircle />
                        <span>Tüm Okumaları Onayla</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-emerald-50/60 ring-1 ring-emerald-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-emerald-900 font-semibold">
                      <span className="text-emerald-700 shrink-0">
                        <Icons.CheckCircle />
                      </span>
                      <span>
                        Çift Katmanlı Muhakeme Doğrulandı · Tüm Sorular Tutarlı ve Onaylı
                      </span>
                    </div>
                    {activeReviewStats.repairedCount > 0 && (
                      <span className="text-[11px] font-medium text-emerald-800 tabular-nums">
                        {activeReviewStats.repairedCount} soruda otomatik tutarlılık kilidi uygulandı
                      </span>
                    )}
                  </div>
                )}

                {/* Güçlü Yönler & Gelişim Alanları */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-200/80">
                    <span className="font-bold text-emerald-900 block mb-1">
                      Edinilen Kazanımlar & Güçlü Yönler
                    </span>
                    <p className="text-emerald-800 leading-relaxed">
                      {result.overallStrengths || "-"}
                    </p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50/50 border border-amber-200/80">
                    <span className="font-bold text-amber-900 block mb-1">
                      Gelişim Alanları & Telafi Önerileri
                    </span>
                    <p className="text-amber-800 leading-relaxed">
                      {result.overallImprovements || "-"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Soru Bazlı Karşılaştırma Listesi */}
              <div className="space-y-3">
                {result.questions
                  .filter((q) => {
                    if (!showOnlyFlaggedQuestions) return true;
                    return (
                      isQuestionFlaggedForAudit(q) &&
                      !activeReviewStats.approvedSet.has(q.questionNo)
                    );
                  })
                  .map((q) => {
                  const qPct =
                    q.maxScore > 0
                      ? Math.round((q.awardedScore / q.maxScore) * 100)
                      : 0;
                  const isExpanded = !collapsedQuestions[q.questionNo];
                  const hasCriteria =
                    q.criteriaBreakdown && q.criteriaBreakdown.length > 0;
                  const isFlagged = isQuestionFlaggedForAudit(q);
                  const isApproved = activeReviewStats.approvedSet.has(q.questionNo);
                  const needsReview = isFlagged && !isApproved;

                  return (
                    <div
                      key={q.questionNo}
                      className={`bg-white p-4 sm:p-5 rounded-2xl border space-y-3 transition-colors ${
                        needsReview
                          ? "border-amber-300 ring-1 ring-amber-200/70"
                          : "border-slate-200"
                      }`}
                    >
                      {/* Soru Üst Başlığı ve Puan Kutusu */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="font-black text-slate-900 tabular-nums">
                              Soru {q.questionNo}
                            </span>
                            {q.learningOutcomeCode && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono font-bold text-indigo-700">
                                  {q.learningOutcomeCode}
                                </span>
                              </>
                            )}
                            {q.theme && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-slate-500 truncate max-w-xs">
                                  {q.theme}
                                </span>
                              </>
                            )}
                            {q.cognitiveLevel && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-slate-500">
                                  {q.cognitiveLevel}
                                </span>
                              </>
                            )}
                            {q.ocrConfidence && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  className={`font-semibold inline-flex items-center gap-1 ${
                                    q.ocrConfidence === "Düşük"
                                      ? "text-rose-700"
                                      : q.ocrConfidence === "Orta"
                                      ? "text-amber-700"
                                      : "text-emerald-700"
                                  }`}
                                >
                                  OCR: {q.ocrConfidence}
                                </span>
                              </>
                            )}
                            {isFlagged && isApproved && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                  <Icons.CheckCircle />
                                  <span>Öğretmen Onayladı</span>
                                </span>
                              </>
                            )}
                            {q.errorType && q.errorType !== "Yok" && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-rose-700 font-semibold">
                                  {q.errorType}
                                </span>
                              </>
                            )}
                          </div>
                          <p className="text-xs font-medium text-slate-800 mt-0.5">
                            {q.learningOutcome}
                          </p>
                          {q.extractedQuestionText && (
                            <p className="text-[11px] text-slate-500 mt-0.5 italic">
                              Soru Kökü: {q.extractedQuestionText}
                            </p>
                          )}
                        </div>

                        {/* Puan Düzenleme */}
                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                          <span
                            className={`text-xs font-bold tabular-nums ${
                              qPct >= 75
                                ? "text-emerald-700"
                                : qPct >= 40
                                ? "text-amber-700"
                                : "text-rose-700"
                            }`}
                          >
                            %{qPct}
                          </span>
                          <div className="flex items-center gap-1 bg-slate-50 px-2.5 py-1 rounded-xl border border-slate-200">
                            <input
                              type="number"
                              min={0}
                              max={q.maxScore}
                              value={q.awardedScore}
                              onChange={(e) =>
                                handleQuestionScoreChange(
                                  q.questionNo,
                                  Number(e.target.value)
                                )
                              }
                              className="w-12 min-h-[34px] text-xs font-black text-indigo-700 bg-white border border-slate-300 rounded-lg py-0.5 text-center tabular-nums outline-none focus:border-indigo-500"
                            />
                            <span className="text-xs font-bold text-slate-600 tabular-nums">
                              / {q.maxScore}p
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Öğretmen İnceleme / OCR Belirsizlik & Otomatik Denetim Onarım Kutusu */}
                      {(needsReview || (q.auditFlags && q.auditFlags.length > 0)) && (
                        <div
                          className={`p-3 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs ${
                            needsReview
                              ? "bg-amber-50/85 ring-1 ring-amber-200/90 text-amber-950"
                              : "bg-slate-50 ring-1 ring-slate-200/80 text-slate-700"
                          }`}
                        >
                          <div className="space-y-1 flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 font-bold">
                              <span
                                className={
                                  needsReview ? "text-amber-700" : "text-slate-600"
                                }
                              >
                                <Icons.AlertCircle />
                              </span>
                              <span>
                                {needsReview
                                  ? `Öğretmen Doğrulaması Öneriliyor (OCR Güveni: ${q.ocrConfidence || "Orta"})`
                                  : "Denetim Kilidi Kaydı"}
                              </span>
                            </div>
                            {q.ocrUncertaintyReason && (
                              <p className="text-[11px] leading-relaxed">
                                {q.ocrUncertaintyReason}
                              </p>
                            )}
                            {Array.isArray(q.auditFlags) &&
                              q.auditFlags.map((flag, fIdx) => (
                                <p
                                  key={fIdx}
                                  className="text-[11px] text-slate-700 leading-relaxed"
                                >
                                  • {flag}
                                </p>
                              ))}
                          </div>
                          {needsReview && (
                            <button
                              type="button"
                              onClick={() =>
                                handleApproveQuestionReading(q.questionNo)
                              }
                              className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap transition-colors"
                            >
                              <Icons.CheckCircle />
                              <span>Okumayı Onayla</span>
                            </button>
                          )}
                        </div>
                      )}

                      {/* Öğrenci Cevabı (Şablona Dönüştürülmüş) ve Hafızadaki Cevap Anahtarı Yan Yana */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 leading-relaxed space-y-1.5">
                          <div>
                            <span className="font-bold text-slate-900 block mb-0.5">
                              Öğrenci Cevabı (Okunan Metin & İşlemler):
                            </span>
                            <p className="text-slate-700 whitespace-pre-wrap">
                              {q.transcribedAnswer || "Boş bırakılmış."}
                            </p>
                          </div>
                          {q.normalizedStudentSteps &&
                            q.normalizedStudentSteps !== q.transcribedAnswer && (
                              <div className="pt-1.5 border-t border-slate-200/80">
                                <span className="font-bold text-indigo-800 block mb-0.5">
                                  Cevap Anahtarı Formatına Dönüştürülmüş Öğrenci Adımları:
                                </span>
                                <p className="text-slate-700 whitespace-pre-wrap">
                                  {q.normalizedStudentSteps}
                                </p>
                              </div>
                            )}
                        </div>
                        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 leading-relaxed">
                          <span className="font-bold text-indigo-900 block mb-1">
                            Hafızadaki Cevap Anahtarı Şablonu & Ölçüt:
                          </span>
                          <p className="text-slate-700 whitespace-pre-wrap">
                            {q.expectedIdealAnswer ||
                              "Değerlendirme listesi kriterlerine göre puanlandı."}
                          </p>
                        </div>
                      </div>

                      {/* Karşılaştırmalı Muhakeme Özeti, Öğretmen Gerekçesi ve Alt Kriter Aç/Kapat Butonu */}
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 pt-1">
                        <div className="text-xs text-slate-700 leading-relaxed space-y-1 flex-1 min-w-0">
                          {q.reasoningSummary && (
                            <div>
                              <strong className="text-indigo-900">
                                Karşılaştırmalı Muhakeme:{" "}
                              </strong>
                              <span>{q.reasoningSummary}</span>
                            </div>
                          )}
                          <div>
                            <strong className="text-slate-900">Gerekçeli Puanlama: </strong>
                            {q.teacherFeedback}
                            {q.remediationTip && (
                              <span className="text-teal-800 font-medium ml-1">
                                ({q.remediationTip})
                              </span>
                            )}
                          </div>
                        </div>

                        {hasCriteria && (
                          <button
                            type="button"
                            onClick={() => toggleQuestionExpand(q.questionNo)}
                            className="min-h-[44px] self-start sm:self-auto px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
                          >
                            <span>
                              {isExpanded
                                ? "Puan Dökümünü Gizle"
                                : `Puan Dökümünü Göster (${q.criteriaBreakdown?.length})`}
                            </span>
                            <span
                              className={`transition-transform ${
                                isExpanded ? "rotate-180" : ""
                              }`}
                            >
                              <Icons.ChevronDown />
                            </span>
                          </button>
                        )}
                      </div>

                      {/* Madde Madde Puan Gerekçe Dökümü (Varsayılan Açık: Hangi Puan Ne İçin Verildi?) */}
                      {isExpanded && hasCriteria && (
                        <div className="pt-2.5 border-t border-slate-100 space-y-2">
                          <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
                            <span>Hangi Puan Ne İçin Verildi? (Kriter Bazlı Gerekçe Dökümü)</span>
                            <span className="font-mono text-indigo-700 tabular-nums">
                              Toplam: {q.awardedScore} / {q.maxScore}p
                            </span>
                          </div>
                          {(q.criteriaBreakdown || []).map((cb, cIdx) => {
                            const stNorm = String(cb.status || "").toLowerCase();
                            const isFull = stNorm.includes("tam");
                            const isPartial =
                              stNorm.includes("kismi") || stNorm.includes("kısmi");
                            return (
                              <div
                                key={cIdx}
                                className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                              >
                                <div className="space-y-0.5 flex-1">
                                  <div className="font-semibold text-slate-900">
                                    {cb.criterion}
                                  </div>
                                  <div className="text-slate-600 text-[11px] leading-relaxed">
                                    <strong className="text-slate-700">Gerekçe:</strong>{" "}
                                    {cb.evidence}
                                  </div>
                                </div>
                                <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                                  <span
                                    className={`text-[11px] font-bold ${
                                      isFull
                                        ? "text-emerald-700"
                                        : isPartial
                                        ? "text-amber-700"
                                        : "text-rose-700"
                                    }`}
                                  >
                                    {isFull ? "Tam" : isPartial ? "Kısmi" : "Eksik"}
                                  </span>
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="number"
                                      min={0}
                                      max={cb.maxPoints || 100}
                                      value={cb.earnedPoints ?? 0}
                                      onChange={(e) =>
                                        handleCriterionScoreChange(
                                          q.questionNo,
                                          cIdx,
                                          Number(e.target.value)
                                        )
                                      }
                                      className="w-12 min-h-[34px] px-1.5 py-0.5 text-xs font-bold text-indigo-700 bg-white border border-slate-300 rounded text-center tabular-nums"
                                    />
                                    <span className="text-slate-500 tabular-nums">
                                      / {cb.maxPoints}p
                                    </span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SEKME 3: SINIF DEĞERLENDİRME LİSTESİ VE KAZANIM ANALİZİ */}
      {activeSubView === "history" && (
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 space-y-4">
          {/* Üst Özet ve Toplu Rapor Butonları */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Sınıf Değerlendirme Listesi ve Kazanım Raporu
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {classAnalytics.filtered.length} Öğrenci · Sınıf Ortalaması:{" "}
                <strong className="text-slate-800">{classAnalytics.avgScore}</strong> · Başarı:{" "}
                <strong className="text-emerald-700">%{classAnalytics.passRate}</strong>
              </p>
            </div>

            <div className="grid grid-cols-2 sm:flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  exportClassPdfReport(classAnalytics.filtered, institutionName)
                }
                disabled={classAnalytics.filtered.length === 0}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Icons.Printer />
                <span>Sınıf PDF İndir</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  exportClassExcelReport(classAnalytics.filtered, institutionName)
                }
                disabled={classAnalytics.filtered.length === 0}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Icons.Download />
                <span>Sınıf Excel İndir</span>
              </button>
              {savedHistory.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAllHistory}
                  className="col-span-2 sm:col-span-1 min-h-[40px] px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Icons.Trash />
                  <span>Temizle</span>
                </button>
              )}
            </div>
          </div>

          {/* Alt Görünüm Seçici (Öğrenci Listesi | Kazanım Başarısı | Karşılaştır) */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setClassSubTab("students")}
                className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  classSubTab === "students"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Öğrenci Puanları
              </button>
              <button
                type="button"
                onClick={() => setClassSubTab("outcomes")}
                className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  classSubTab === "outcomes"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Kazanım Analizi
              </button>
              <button
                type="button"
                onClick={() => setClassSubTab("compare")}
                className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  classSubTab === "compare"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                İkili Karşılaştır
              </button>
            </div>

            {classSubTab === "students" && savedHistory.length > 0 && (
              <div className="flex items-center gap-2">
                <div className="relative flex-1 sm:w-56">
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Öğrenci ara..."
                    className="w-full text-xs px-3 py-2 pl-8 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-500 outline-none"
                  />
                  <span className="absolute left-2.5 top-2.5 text-slate-400">
                    <Icons.Search />
                  </span>
                </div>
                {classAnalytics.uniqueClasses.length > 1 && (
                  <select
                    value={historyClassFilter}
                    onChange={(e) => setHistoryClassFilter(e.target.value)}
                    className="text-xs px-2.5 py-2 rounded-xl border border-slate-200 bg-slate-50 text-slate-700"
                  >
                    <option value="ALL">Tüm Sınıflar</option>
                    {classAnalytics.uniqueClasses.map((cls) => (
                      <option key={cls} value={cls}>
                        {cls}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </div>

          {/* ALT SEKME 1: ÖĞRENCİ PUAN LİSTESİ */}
          {classSubTab === "students" && (
            <>
              {classAnalytics.filtered.length === 0 ? (
                <div className="text-center py-10 space-y-2">
                  <p className="text-sm font-semibold text-slate-700">
                    Henüz değerlendirilmiş öğrenci bulunmuyor.
                  </p>
                  <p className="text-xs text-slate-500">
                    "Kağıt Oku" sekmesinden öğrenci kağıtlarını okutarak sınıf listesini oluşturabilirsiniz.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600">
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">Öğrenci</th>
                        {classAnalytics.outcomes.map((o) => (
                          <th
                            key={o.questionNo}
                            className="hidden md:table-cell py-2.5 px-2.5 text-center tabular-nums"
                          >
                            S.{o.questionNo} ({o.maxScore}p)
                          </th>
                        ))}
                        <th className="py-2.5 px-3 text-center">Toplam</th>
                        <th className="py-2.5 px-3 text-right">İşlem</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {classAnalytics.filtered.map((item, idx) => (
                        <tr
                          key={item.id || idx}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="py-3 px-3 font-mono text-slate-400 tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-bold text-slate-900">
                              {item.studentName}
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums flex flex-wrap items-center gap-1.5">
                              <span>
                                No: {item.studentNumber || "-"} · Sınıf:{" "}
                                {item.className || "-"}
                              </span>
                              {(() => {
                                const approvedSet = new Set(item.approvedQuestionNos || []);
                                const pendingItemCount = (item.questions || []).filter(
                                  (q) =>
                                    isQuestionFlaggedForAudit(q) &&
                                    !approvedSet.has(q.questionNo)
                                ).length;
                                return pendingItemCount > 0 ? (
                                  <span className="text-amber-700 font-semibold">
                                    · {pendingItemCount} Soru Onay Bekliyor
                                  </span>
                                ) : null;
                              })()}
                            </div>
                          </td>
                          {classAnalytics.outcomes.map((o) => {
                            const fq = (item.questions || []).find(
                              (q) => q.questionNo === o.questionNo
                            );
                            return (
                              <td
                                key={o.questionNo}
                                className="hidden md:table-cell py-3 px-2.5 text-center font-mono font-semibold text-slate-700 tabular-nums"
                              >
                                {fq ? fq.awardedScore : "-"}
                              </td>
                            );
                          })}
                          <td className="py-3 px-3 text-center font-black text-indigo-700 text-sm tabular-nums">
                            {item.totalScore}
                          </td>
                          <td className="py-3 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowOnlyFlaggedQuestions(false);
                                  setResult(item);
                                  setActiveSubView("matrix");
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold text-xs cursor-pointer"
                              >
                                Karne
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  exportStudentPdfReport(item, institutionName)
                                }
                                className="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] cursor-pointer"
                                title="PDF İndir"
                              >
                                PDF
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  exportStudentExcelReport(item, institutionName)
                                }
                                className="hidden sm:inline-block px-2 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold text-[11px] cursor-pointer"
                                title="Excel İndir"
                              >
                                XLSX
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteHistoryItem(item.id)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                title="Sil"
                              >
                                <Icons.Trash />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {/* ALT SEKME 2: ÖĞRENME ÇIKTISI (KAZANIM) ANALİZ TABLOSU */}
          {classSubTab === "outcomes" && (
            <div className="space-y-3">
              {classAnalytics.outcomes.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">
                  Kazanım analizi için en az bir öğrenci kağıdı değerlendirilmelidir.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {classAnalytics.outcomes.map((o) => (
                    <div
                      key={o.questionNo}
                      className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 flex-1">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-bold text-slate-900">
                            Soru {o.questionNo}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-bold text-indigo-700">
                            {o.learningOutcomeCode}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-500">
                            {o.cognitiveLevel}
                          </span>
                        </div>
                        <div className="text-xs font-medium text-slate-800">
                          {o.learningOutcome}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          Tam Puan: {o.fullCount} Öğr. · Kısmi: {o.partialCount} Öğr. · Boş/0: {o.zeroCount} Öğr.
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right tabular-nums">
                          <div className="text-[11px] text-slate-500">
                            Sınıf Ort.
                          </div>
                          <div className="text-sm font-black text-slate-900">
                            {o.avg} / {o.maxScore}
                          </div>
                        </div>
                        <div className="w-24 space-y-1">
                          <div className="text-right text-xs font-bold tabular-nums">
                            %{o.pct}
                          </div>
                          <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                o.pct >= 75
                                  ? "bg-emerald-600"
                                  : o.pct >= 50
                                  ? "bg-amber-500"
                                  : "bg-rose-600"
                              }`}
                              style={{ width: `${Math.min(100, o.pct)}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ALT SEKME 3: İKİLİ ÖĞRENCİ KARŞILAŞTIRMA */}
          {classSubTab === "compare" && (
            <div className="space-y-3">
              {savedHistory.length < 2 ? (
                <div className="text-center py-8 text-xs text-slate-500">
                  İkili karşılaştırma için sınıfta en az 2 değerlendirilmiş öğrenci bulunmalıdır.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <select
                      value={compareIds[0]}
                      onChange={(e) =>
                        setCompareIds([e.target.value, compareIds[1]])
                      }
                      className="text-xs px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 font-medium"
                    >
                      <option value="">1. Öğrenciyi Seçin</option>
                      {savedHistory.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.studentName} ({s.totalScore}p)
                        </option>
                      ))}
                    </select>
                    <select
                      value={compareIds[1]}
                      onChange={(e) =>
                        setCompareIds([compareIds[0], e.target.value])
                      }
                      className="text-xs px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-800 font-medium"
                    >
                      <option value="">2. Öğrenciyi Seçin</option>
                      {savedHistory.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.studentName} ({s.totalScore}p)
                        </option>
                      ))}
                    </select>
                  </div>

                  {comparedStudentA && comparedStudentB && (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-700">
                            <th className="py-2.5 px-3">Soru & Kazanım</th>
                            <th className="py-2.5 px-3 text-center">
                              {comparedStudentA.studentName}
                            </th>
                            <th className="py-2.5 px-3 text-center">
                              {comparedStudentB.studentName}
                            </th>
                            <th className="py-2.5 px-3 text-center">Fark</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {classAnalytics.outcomes.map((o) => {
                            const qa = comparedStudentA.questions.find(
                              (q) => q.questionNo === o.questionNo
                            );
                            const qb = comparedStudentB.questions.find(
                              (q) => q.questionNo === o.questionNo
                            );
                            const sa = qa ? Number(qa.awardedScore) || 0 : 0;
                            const sb = qb ? Number(qb.awardedScore) || 0 : 0;
                            const diff = sa - sb;
                            return (
                              <tr key={o.questionNo}>
                                <td className="py-2.5 px-3 font-medium text-slate-800">
                                  S.{o.questionNo} · [{o.learningOutcomeCode}]{" "}
                                  {o.learningOutcome}
                                </td>
                                <td className="py-2.5 px-3 text-center font-bold text-indigo-700 tabular-nums">
                                  {sa} / {o.maxScore}
                                </td>
                                <td className="py-2.5 px-3 text-center font-bold text-indigo-700 tabular-nums">
                                  {sb} / {o.maxScore}
                                </td>
                                <td className="py-2.5 px-3 text-center font-mono font-bold tabular-nums">
                                  {diff > 0 ? `+${diff}` : diff}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
