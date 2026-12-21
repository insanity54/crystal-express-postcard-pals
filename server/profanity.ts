import { readFileSync } from "node:fs";
import { join } from "node:path";

// English profanity list from https://github.com/dsojevic/profanity-list (MIT).
// See PROFANITY-LICENSE.txt in this directory. The upstream JSON uses `*`
// to repeat the previous character one or more times and provides exception
// patterns to avoid false positives such as "cocktail" or "hello".
type RawEntry = {
  id: string;
  match: string;
  severity?: number;
  tags?: string[];
  exceptions?: string[];
  exactOnly?: boolean;
};

type CompiledPattern = {
  id: string;
  alt: string;
  phrase: boolean;
  exactOnly: boolean;
  regex: RegExp;
  exceptions: string[];
};

const UPSTREAM_LIST: RawEntry[] = JSON.parse(
  readFileSync(join(import.meta.dir, "profanity-en.json"), "utf8")
);

const EXTRA_ENTRIES: RawEntry[] = [
  {
    id: "extra-ass-compounds",
    match:
      "dumbass|dumbasses|jackass|jackasses|badass|badasses|smartass|smartasses|hardass|hardasses|bitchass|bitchasses|asshat|asshats|asswipe|asswipes|assface|assfaces|assclown|assclowns|asshole|assholes",
    severity: 4,
  },
  {
    id: "extra-asses",
    match: "asses",
    severity: 2,
    exactOnly: true,
  },
  {
    id: "extra-slut",
    match: "slut|sluts|slutty|sluttish|sluttier|sluttiest|sluttiness",
    severity: 3,
  },
  {
    id: "extra-sex",
    match: "sexy|sexier|sexiest|sexual|sexually|sexuality|sexist|sexists|sexism|sexting|sextape|sextapes",
    severity: 3,
  },
  {
    id: "extra-rape",
    match: "raped|rapes|rapists",
    severity: 4,
    exactOnly: true,
  },
  {
    id: "extra-anal",
    match: "anal beads|anal bead|anal sex|anal play",
    severity: 3,
  },
];

const ENTRIES: RawEntry[] = [...UPSTREAM_LIST, ...EXTRA_ENTRIES];

// Short words are too prone to Scunthorpe-style false positives as substrings
// (class, grape, analysis, Sussex, etc.), so only exact tokens match for these.
const EXACT_ONLY_IDS = new Set([
  "ass",
  "anal",
  "sex",
  "rape",
  "fag",
  "extra-asses",
  "extra-rape",
]);

// Mostly sourced from the upstream exception lists, plus a few common benign
// words that still sit next to a short profanity at a token boundary.
const BENIGN_TOKENS = new Set([
  "hancock",
  "hitchcock",
  "dickens",
  "dickensian",
  "dickenson",
  "dickerson",
  "dickinson",
  "dickson",
  "mitchell",
  "satchell",
  "scunthorpe",
  "penistone",
  "pussycat",
  "pussycats",
  "snigger",
  "sniggers",
  "sniggered",
  "sniggering",
  "therapist",
  "therapists",
  "draping",
  "scraping",
  "scrapings",
  "sextant",
  "sextants",
  "sextet",
  "sextets",
  "sexton",
  "sextons",
]);

const LEET_MAP: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
  "9": "g",
  "@": "a",
  "$": "s",
  "!": "i",
};
const LEET_RE = /[01345789@$!]/g;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeName(value: string, useLeet: boolean): string {
  let text = value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (useLeet) {
    text = text.replace(LEET_RE, (ch) => LEET_MAP[ch] || ch);
  }
  text = text.replace(/[^a-z0-9]+/g, " ").trim();
  if (!text) return "";
  return text
    .split(/\s+/)
    .map((token) => token.replace(/(.)\1{2,}/g, "$1$1"))
    .join(" ");
}

function normalizeAlt(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compileAlt(alt: string): RegExp {
  let source = "";
  for (const ch of alt) {
    if (ch === "*") {
      if (source) source += "+";
      else source += "[a-z0-9]+";
    } else if (ch === " ") {
      source += "\\s+";
    } else {
      source += escapeRegex(ch);
    }
  }
  return new RegExp(source, "g");
}

const PATTERNS: CompiledPattern[] = [];
for (const entry of ENTRIES) {
  const exactOnly = entry.exactOnly === true || EXACT_ONLY_IDS.has(entry.id);
  for (const rawAlt of entry.match.split("|")) {
    const alt = normalizeAlt(rawAlt);
    if (!alt) continue;
    PATTERNS.push({
      id: entry.id,
      alt,
      phrase: alt.includes(" "),
      exactOnly,
      regex: compileAlt(alt),
      exceptions: (entry.exceptions ?? []).map(normalizeAlt).filter(Boolean),
    });
  }
}

function exceptionMatches(token: string, matched: string, exceptions: string[]): boolean {
  for (const exception of exceptions) {
    const expanded = exception.replace(/\*/g, matched);
    if (token === expanded || token.startsWith(expanded) || token.endsWith(expanded)) {
      return true;
    }
  }
  return false;
}

function checkToken(token: string): boolean {
  if (!token || BENIGN_TOKENS.has(token)) return false;
  for (const pattern of PATTERNS) {
    if (pattern.phrase) continue;
    if (pattern.exactOnly) {
      pattern.regex.lastIndex = 0;
      const match = pattern.regex.exec(token);
      if (match && match.index === 0 && match[0].length === token.length) return true;
      continue;
    }
    pattern.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(token))) {
      const matched = match[0];
      if (match.index === pattern.regex.lastIndex) pattern.regex.lastIndex += 1;
      if (!matched) continue;
      const start = match.index;
      const end = start + matched.length;
      if (start === 0 && end === token.length) return true;
      if (start === 0 || end === token.length) {
        if (!exceptionMatches(token, matched, pattern.exceptions)) return true;
      }
    }
  }
  return false;
}

function checkPhrases(normalized: string): boolean {
  for (const pattern of PATTERNS) {
    if (!pattern.phrase) continue;
    pattern.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(normalized))) {
      const matched = match[0];
      if (match.index === pattern.regex.lastIndex) pattern.regex.lastIndex += 1;
      if (!matched) continue;
      const start = match.index;
      const end = start + matched.length;
      const leftBoundary = start === 0 || normalized[start - 1] === " ";
      const rightBoundary = end === normalized.length || normalized[end] === " ";
      if (leftBoundary && rightBoundary) return true;
    }
  }
  return false;
}

export function containsProfanity(value: string): boolean {
  if (!value) return false;
  for (const useLeet of [false, true]) {
    const normalized = normalizeName(value, useLeet);
    if (!normalized) continue;
    const tokens = normalized.split(" ");
    for (const token of tokens) {
      if (checkToken(token)) return true;
    }
    if (checkPhrases(normalized)) return true;
    if (tokens.length >= 2 && tokens.every((token) => token.length <= 2)) {
      if (checkToken(tokens.join(""))) return true;
    }
  }
  return false;
}
