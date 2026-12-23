import pdfParse from "pdf-parse/lib/pdf-parse.js";
import { getStorageBuffer } from "./storageService.js";

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "then", "else", "when", "where",
  "why", "how", "all", "any", "both", "each", "few", "more", "most", "other",
  "some", "such", "no", "nor", "not", "only", "own", "same", "so", "than",
  "too", "very", "can", "will", "just", "should", "now", "is", "are", "was",
  "were", "be", "been", "being", "have", "has", "had", "having", "do", "does",
  "did", "doing", "would", "could", "ought", "of", "at", "by", "for", "with",
  "about", "against", "between", "into", "through", "during", "before",
  "after", "above", "below", "to", "from", "up", "down", "in", "out", "on",
  "off", "over", "under", "again", "further", "once", "here", "there", "this",
  "that", "these", "those", "am", "it", "its", "itself", "they", "them",
  "their", "theirs", "we", "us", "our", "ours", "you", "your", "yours",
  "he", "him", "his", "she", "her", "hers", "which", "who", "whom", "what",
  "as", "until", "while", "also", "may", "might", "must", "shall", "within",
  "without", "using", "used", "use", "via", "per", "etc", "page",
]);

const DOC_TYPE_RULES = [
  {
    type: "Resume / CV",
    keywords: ["experience", "education", "skills", "curriculum vitae", "resume", "projects", "internship", "certifications", "linkedin", "github"],
  },
  {
    type: "Invoice / Financial Statement",
    keywords: ["invoice", "subtotal", "total amount", "tax", "gst", "payment", "receipt", "billing", "due date", "amount due", "balance"],
  },
  {
    type: "Academic / Research Paper",
    keywords: ["abstract", "introduction", "methodology", "references", "conclusion", "et al", "hypothesis", "experiment", "literature review", "results"],
  },
  {
    type: "Legal / Contract",
    keywords: ["agreement", "hereinafter", "party", "parties", "terms and conditions", "clause", "liability", "jurisdiction", "warranty", "confidential"],
  },
  {
    type: "Technical Guide / Documentation",
    keywords: ["api", "configuration", "installation", "endpoint", "function", "database", "server", "client", "architecture", "deployment", "command"],
  },
  {
    type: "Study Notes / Course Material",
    keywords: ["chapter", "unit", "definition", "example", "exercise", "lecture", "syllabus", "notes", "question", "answer", "theorem"],
  },
  {
    type: "Business Report / Proposal",
    keywords: ["executive summary", "quarterly", "revenue", "strategy", "stakeholders", "roadmap", "milestone", "objective", "kpi", "growth"],
  },
];

function cleanText(raw = "") {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

function splitSentences(text) {
  const normalized = text.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
  const masked = normalized.replace(/(\d)\.(\d)/g, "$1__DEC__$2");
  const raw = masked.match(/[^.!?]+[.!?]+/g) || [masked];
  return raw
    .map((s) => s.replace(/__DEC__/g, ".").trim())
    .filter((s) => {
      const words = s.split(/\s+/).length;
      return words >= 6 && words <= 65 && /[a-zA-Z]{3,}/.test(s);
    });
}

function detectDocumentType(lowerText) {
  let bestType = "General Document";
  let bestScore = 0;

  for (const rule of DOC_TYPE_RULES) {
    let score = 0;
    for (const kw of rule.keywords) {
      if (lowerText.includes(kw)) score += 1;
    }
    if (score > bestScore && score >= 2) {
      bestScore = score;
      bestType = rule.type;
    }
  }
  return bestType;
}

function extractTopics(words, limit = 8) {
  const freq = new Map();
  for (const w of words) {
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => word.charAt(0).toUpperCase() + word.slice(1));
}

function extractSections(cleanedText) {
  const lines = cleanedText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const headings = [];
  const seen = new Set();

  for (const line of lines) {
    if (line.length < 4 || line.length > 68) continue;
    if (/[.,;]$/.test(line)) continue;
    const isNumbered = /^(\d+(\.\d+)?|[IVX]+)[.)]\s+[A-Z]/.test(line);
    const isUpperHeading =
      line === line.toUpperCase() && /[A-Z]{3,}/.test(line) && line.split(/\s+/).length <= 7;
    const isTitleCaseHeading =
      /^[A-Z][a-zA-Z0-9\s:&/-]{3,45}$/.test(line) &&
      line.split(/\s+/).length <= 6 &&
      !line.includes("http");

    if (isNumbered || isUpperHeading || isTitleCaseHeading) {
      const normalized = line.toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        headings.push(line);
      }
    }
    if (headings.length >= 8) break;
  }

  return headings;
}

function extractEntities(text) {
  const amounts = [
    ...new Set(
      (text.match(/(?:₹|\$|€|£|USD|INR|Rs\.?)\s?\d[\d,]*(?:\.\d{1,2})?/gi) || []).slice(0, 5)
    ),
  ];
  const dates = [
    ...new Set(
      (
        text.match(
          /\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})\b/gi
        ) || []
      ).slice(0, 5)
    ),
  ];
  const emails = [
    ...new Set(
      (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []).slice(0, 4)
    ),
  ];
  const percentages = [
    ...new Set((text.match(/\b\d+(?:\.\d+)?%/g) || []).slice(0, 5)),
  ];

  return { amounts, dates, emails, percentages };
}

function scoreSentences(sentences, wordFreq) {
  const signalWords = [
    "overview", "summary", "purpose", "objective", "conclusion", "important",
    "provides", "explains", "describes", "includes", "designed", "main",
    "key", "result", "total", "therefore", "aims", "focuses", "covers",
  ];

  return sentences.map((sentence, idx) => {
    const tokens = tokenize(sentence);
    const wordScore = tokens.reduce((sum, t) => sum + (wordFreq.get(t) || 0), 0);
    const normScore = tokens.length > 0 ? wordScore / Math.sqrt(tokens.length) : 0;

    let positionBoost = 0;
    if (idx < 3) positionBoost += 2.5;
    else if (idx >= sentences.length - 2) positionBoost += 1.2;

    const lower = sentence.toLowerCase();
    const signalBoost = signalWords.some((s) => lower.includes(s)) ? 1.8 : 0;

    return {
      sentence,
      idx,
      score: normScore + positionBoost + signalBoost,
    };
  });
}

function pickDiverseTopSentences(scored, count, excludeSet = new Set()) {
  const ranked = [...scored].sort((a, b) => b.score - a.score);
  const chosen = [];

  for (const item of ranked) {
    if (excludeSet.has(item.idx)) continue;
    const itemTokens = new Set(tokenize(item.sentence));
    const tooSimilar = chosen.some((c) => {
      const cTokens = new Set(tokenize(c.sentence));
      let overlap = 0;
      for (const t of itemTokens) if (cTokens.has(t)) overlap++;
      const minLen = Math.min(itemTokens.size, cTokens.size) || 1;
      return overlap / minLen > 0.6;
    });

    if (!tooSimilar) {
      chosen.push(item);
      if (chosen.length >= count) break;
    }
  }

  return chosen.sort((a, b) => a.idx - b.idx);
}

/**
 * Analyze a PDF file (from R2 or local storage) and return structured metadata,
 * short summary, key takeaways, topics, and detected structure.
 */
export async function analyzePdf(storageKey, fileName, preloaded) {
  const { buffer, size: fileSize } =
    preloaded || (await getStorageBuffer(storageKey));

  const parsed = await pdfParse(buffer);
  const cleaned = cleanText(parsed.text || "");
  const wordMatches = cleaned ? cleaned.split(/\s+/).filter(Boolean) : [];
  const wordCount = wordMatches.length;
  const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 200));

  const title =
    parsed.info?.Title?.trim() ||
    fileName.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ");
  const author = parsed.info?.Author?.trim() || null;

  if (wordCount < 10) {
    return {
      fileName,
      title,
      author,
      fileSize,
      pageCount: parsed.numpages || 1,
      wordCount,
      readingTimeMinutes: 1,
      hasExtractableText: false,
      documentType: "Scanned / Image-Based PDF",
      shortSummary:
        "This PDF appears to contain scanned images or graphics with very little selectable text. You can still preview or download the full document directly from your vault.",
      keyTakeaways: [
        `Contains ${parsed.numpages || 1} page(s) (${(fileSize / 1024).toFixed(1)} KB).`,
        "No machine-readable text layer was found inside this PDF.",
      ],
      topics: ["Scanned PDF", "Visual Document"],
      sections: [],
      entities: { amounts: [], dates: [], emails: [], percentages: [] },
      previewExcerpt: "",
    };
  }

  const tokens = tokenize(cleaned);
  const wordFreq = new Map();
  for (const t of tokens) {
    wordFreq.set(t, (wordFreq.get(t) || 0) + 1);
  }

  const sentences = splitSentences(cleaned);
  const scored = scoreSentences(sentences, wordFreq);

  const summaryItems = pickDiverseTopSentences(scored, 3);
  const usedIndices = new Set(summaryItems.map((s) => s.idx));

  const shortSummary =
    summaryItems.length > 0
      ? summaryItems.map((s) => s.sentence).join(" ")
      : cleaned.slice(0, 420);

  const takeawayItems = pickDiverseTopSentences(scored, 5, usedIndices);
  const bulletLines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^[•\-*▪]\s+\S{12,180}$/.test(l))
    .map((l) => l.replace(/^[•\-*▪]\s+/, ""))
    .slice(0, 4);

  const keyTakeaways =
    takeawayItems.length >= 2
      ? takeawayItems.map((s) => s.sentence)
      : bulletLines.length > 0
        ? bulletLines
        : summaryItems.map((s) => s.sentence);

  const documentType = detectDocumentType(cleaned.toLowerCase());
  const topics = extractTopics(tokens, 8);
  const sections = extractSections(cleaned);
  const entities = extractEntities(cleaned);

  return {
    fileName,
    title,
    author,
    fileSize,
    pageCount: parsed.numpages || 1,
    wordCount,
    readingTimeMinutes,
    hasExtractableText: true,
    documentType,
    shortSummary,
    keyTakeaways,
    topics,
    sections,
    entities,
    previewExcerpt: cleaned.slice(0, 750) + (cleaned.length > 750 ? "..." : ""),
  };
}

/**
 * Answer a user question about a PDF using its parsed text content.
 */
export async function askPdfQuestion(storageKey, fileName, question) {
  const preloaded = await getStorageBuffer(storageKey);
  const analysis = await analyzePdf(storageKey, fileName, preloaded);

  if (!analysis.hasExtractableText) {
    return {
      answer:
        "This PDF looks like a scanned image without selectable text, so I can only inspect its page count and file size.",
      relevantExcerpts: [],
    };
  }

  const parsed = await pdfParse(preloaded.buffer);
  const cleaned = cleanText(parsed.text || "");
  const qLower = question.toLowerCase().trim();

  // Intent shortcuts for common quick questions
  if (
    /(summary|summarize|overview|meaning|matlab|about|kya hai|explain|short)/i.test(
      qLower
    )
  ) {
    return {
      answer: `${analysis.documentType}: ${analysis.shortSummary}`,
      relevantExcerpts: analysis.keyTakeaways.slice(0, 3),
    };
  }

  if (/(topic|keyword|theme|subject)/i.test(qLower)) {
    return {
      answer: `The main topics covered in "${analysis.title}" are: ${analysis.topics.join(", ")}.`,
      relevantExcerpts: analysis.sections.slice(0, 4),
    };
  }

  if (/(number|amount|price|cost|money|date|email|percent|stat)/i.test(qLower)) {
    const parts = [];
    if (analysis.entities.amounts.length)
      parts.push(`Amounts: ${analysis.entities.amounts.join(", ")}`);
    if (analysis.entities.dates.length)
      parts.push(`Dates: ${analysis.entities.dates.join(", ")}`);
    if (analysis.entities.percentages.length)
      parts.push(`Percentages: ${analysis.entities.percentages.join(", ")}`);
    if (analysis.entities.emails.length)
      parts.push(`Emails: ${analysis.entities.emails.join(", ")}`);

    if (parts.length > 0) {
      return {
        answer: `Here are the key figures and details found in the document:\n${parts.join(" • ")}`,
        relevantExcerpts: [],
      };
    }
  }

  // General sentence matching for custom user queries
  const qTokens = tokenize(question);
  const sentences = splitSentences(cleaned);

  const scoredMatches = sentences
    .map((sentence) => {
      const sLower = sentence.toLowerCase();
      let matches = 0;
      for (const qt of qTokens) {
        if (sLower.includes(qt)) matches += 1;
      }
      return { sentence, matches };
    })
    .filter((item) => item.matches > 0)
    .sort((a, b) => b.matches - a.matches)
    .slice(0, 3);

  if (scoredMatches.length === 0) {
    return {
      answer: `I couldn't find an exact match for "${question}" in this PDF. Overall, this ${analysis.documentType.toLowerCase()} discusses ${analysis.topics.slice(0, 4).join(", ")}.`,
      relevantExcerpts: [analysis.shortSummary],
    };
  }

  return {
    answer: scoredMatches.map((m) => m.sentence).join(" "),
    relevantExcerpts: scoredMatches.map((m) => m.sentence),
  };
}
