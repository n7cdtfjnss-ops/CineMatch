import * as pdfjsLib from "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs";

/**
 * Mood2Movie PWA
 * - Loads PDF from URL or local file
 * - Parses entries into {title, year, section, desc, problematic}
 * - Runs a deep mood quiz (12 questions, mostly multiple choice)
 * - Filters + scores movies and recommends best match + top backups
 */

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs";

const $ = (id) => document.getElementById(id);

const state = {
  movies: [],
  quiz: null,
  answers: {},
  lastResultPool: [],
};

const FEATURE_KEYS = [
  "intensity",
  "darkness",
  "pace_slow",
  "weirdness",
  "romance",
  "humor",
  "action",
  "emotional",
  "contemplative",
  "horror",
];

const SECTION_PRIORS = {
  "HIGH-ART / CINEMA": { pace_slow: 0.7, contemplative: 0.7, emotional: 0.5, weirdness: 0.3, darkness: 0.4, intensity: 0.4 },
  "EMOTIONAL / DRAMA": { emotional: 0.8, pace_slow: 0.5, darkness: 0.4, intensity: 0.5 },
  "PSYCHOLOGICAL THRILLERS / MIND-BENDERS": { intensity: 0.8, darkness: 0.7, weirdness: 0.6, pace_slow: 0.4 },
  "SCI-FI": { weirdness: 0.5, contemplative: 0.5, intensity: 0.5, pace_slow: 0.4 },
  "FANTASY / MAGICAL REALISM": { weirdness: 0.6, emotional: 0.5, humor: 0.3, pace_slow: 0.4 },
  "CRIME / NOIR / MYSTERY": { intensity: 0.7, darkness: 0.6, pace_slow: 0.4 },
  "ACCESSIBLE MOVIES (SMART BUT LIGHTER)": { humor: 0.5, emotional: 0.4, darkness: 0.2, intensity: 0.4 },
  "CINEMATIC ROMANCE": { romance: 0.9, emotional: 0.6, darkness: 0.3, pace_slow: 0.4 },
  "A24 CORE": { intensity: 0.8, darkness: 0.8, weirdness: 0.6, horror: 0.6 },
  "NOLAN CORE": { intensity: 0.7, action: 0.6, pace_slow: 0.3, weirdness: 0.4 },
  "WAR FILMS": { intensity: 0.8, darkness: 0.7, emotional: 0.6 },
  "ANIMATION": { emotional: 0.5, weirdness: 0.4, humor: 0.4, darkness: 0.2 },
  "FOREIGN FILMS": { contemplative: 0.5, pace_slow: 0.5, darkness: 0.4 },
  "SURREALISM": { weirdness: 0.95, pace_slow: 0.6, darkness: 0.5 },
  "SYMBOLIC CINEMA": { weirdness: 0.7, contemplative: 0.8, pace_slow: 0.7, darkness: 0.5 },
  "EXISTENTIALISM CINEMA": { contemplative: 0.9, pace_slow: 0.7, darkness: 0.5, emotional: 0.5 },
  "SMUT WITH A PLOT": { romance: 0.5, intensity: 0.6, darkness: 0.4, weirdness: 0.4 },
  "MONOLOGUE CENTRAL": { emotional: 0.6, intensity: 0.6, contemplative: 0.5 },
  "GAY": { romance: 0.6, emotional: 0.6, darkness: 0.3 },
  "TELEVISION SERIES": { pace_slow: 0.4, intensity: 0.5, contemplative: 0.4 },
};

const KEYWORD_WEIGHTS = {
  grief: { emotional: 0.4, darkness: 0.2 },
  heartbreak: { emotional: 0.4, romance: 0.2 },
  loneliness: { emotional: 0.3, contemplative: 0.2 },
  warm: { darkness: -0.2, emotional: 0.1 },
  gentle: { darkness: -0.3, intensity: -0.2 },
  comfort: { darkness: -0.2, emotional: 0.1 },
  whimsy: { humor: 0.2, weirdness: 0.2, darkness: -0.1 },
  satire: { humor: 0.3, darkness: 0.1 },
  funny: { humor: 0.3 },
  humor: { humor: 0.2 },
  stressful: { intensity: 0.3, darkness: 0.2 },
  tense: { intensity: 0.3 },
  anxiety: { intensity: 0.3, darkness: 0.2 },
  madness: { weirdness: 0.2, darkness: 0.2, intensity: 0.2 },
  obsession: { intensity: 0.2, darkness: 0.2 },
  surreal: { weirdness: 0.4 },
  dream: { weirdness: 0.2 },
  slow: { pace_slow: 0.3 },
  meditative: { pace_slow: 0.3, contemplative: 0.3 },
  philosoph: { contemplative: 0.3 },
  moral: { contemplative: 0.2 },
  war: { intensity: 0.3, darkness: 0.3, emotional: 0.2 },
  violence: { darkness: 0.3, intensity: 0.2 },
  horror: { horror: 0.4, darkness: 0.3 },
  monster: { horror: 0.2, weirdness: 0.2 },
  romance: { romance: 0.3, emotional: 0.1 },
  love: { romance: 0.2, emotional: 0.1 },
  action: { action: 0.4, pace_slow: -0.2 },
};

function clamp01(x) { return Math.max(0, Math.min(1, x)); }
function emptyVec() { return Object.fromEntries(FEATURE_KEYS.map(k => [k, 0])); }
function addInto(dst, src, scale=1) {
  for (const [k, v] of Object.entries(src)) {
    if (k in dst) dst[k] = dst[k] + v * scale;
  }
}
function normalizeVec(v) {
  const out = {};
  for (const k of FEATURE_KEYS) out[k] = clamp01(v[k] ?? 0);
  return out;
}
function textToVec(text) {
  const v = emptyVec();
  const t = (text || "").toLowerCase();
  for (const [kw, w] of Object.entries(KEYWORD_WEIGHTS)) {
    if (t.includes(kw)) addInto(v, w, 1);
  }
  return normalizeVec(v);
}
function sectionToVec(section) {
  const v = emptyVec();
  if (!section) return v;
  if (SECTION_PRIORS[section]) { addInto(v, SECTION_PRIORS[section], 1); return normalizeVec(v); }
  const up = section.toUpperCase();
  for (const [sec, prior] of Object.entries(SECTION_PRIORS)) {
    if (up.includes(sec) || sec.includes(up)) { addInto(v, prior, 1); return normalizeVec(v); }
  }
  return v;
}
function movieVec(m) {
  const v = emptyVec();
  addInto(v, sectionToVec(m.section), 0.7);
  addInto(v, textToVec(m.description), 0.6);
  if (m.problematic) addInto(v, { darkness: 0.1, intensity: 0.1 }, 1);
  return normalizeVec(v);
}
function cosineSim(a, b) {
  const da = FEATURE_KEYS.map(k => a[k] ?? 0);
  const db = FEATURE_KEYS.map(k => b[k] ?? 0);
  let dot = 0, na = 0, nb = 0;
  for (let i=0;i<da.length;i++) {
    dot += da[i]*db[i];
    na += da[i]*da[i];
    nb += db[i]*db[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na)*Math.sqrt(nb));
}

const SECTION_HEADER_RE = /^[A-Z0-9][A-Z0-9\s/&\-\(\)\.\+]+$/;

function normalizeWhitespace(s) {
  return (s || "").replace(/\s+/g, " ").trim();
}
function looksLikeSectionHeader(line) {
  const l = normalizeWhitespace(line);
  if (!l || l.length < 3) return false;
  if (l.includes("COLOR LEGEND") || l.includes("PROBLEMATIC WARNING")) return true;
  if (l.includes(" – ") || l.includes(" - ")) return false;
  return SECTION_HEADER_RE.test(l);
}

const ENTRY_RE = /^(?<star>\*)?(?<title>.+?)\s*\((?<year>\d{4})\)\s*[–-]\s*(?<desc>.+)$/;
const TV_ENTRY_RE = /^(?<title>.+?)\s*[–-]\s*(?<desc>.+)$/;

function parseMoviesFromText(fullText) {
  const movies = [];
  let section = "UNSORTED";
  const lines = (fullText || "").split(/\r?\n/);

  for (const raw of lines) {
    const line = normalizeWhitespace(raw);
    if (!line) continue;

    if (looksLikeSectionHeader(line)) {
      section = line;
      continue;
    }

    const m = line.match(ENTRY_RE);
    if (m && m.groups) {
      movies.push({
        title: normalizeWhitespace(m.groups.title),
        year: Number(m.groups.year),
        section,
        description: normalizeWhitespace(m.groups.desc),
        problematic: Boolean(m.groups.star),
        raw: line,
      });
      continue;
    }

    if ((line.includes(" – ") || line.includes(" - ")) && !line.startsWith("● ")) {
      const tm = line.match(TV_ENTRY_RE);
      if (tm && tm.groups) {
        const title = normalizeWhitespace(tm.groups.title);
        const desc = normalizeWhitespace(tm.groups.desc);
        if (title.length > 2 && desc.length > 5) {
          movies.push({
            title: title.replace(/^\*/, "").trim(),
            year: null,
            section,
            description: desc,
            problematic: title.startsWith("*"),
            raw: line,
          });
        }
      }
    }
  }

  // Dedup by (title,year)
  const seen = new Set();
  const uniq = [];
  for (const mv of movies) {
    const key = `${mv.title.toLowerCase()}::${mv.year ?? "na"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(mv);
  }
  return uniq;
}

async function pdfToText(arrayBuffer) {
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const chunks = [];
  for (let p=1; p<=pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const strings = content.items.map(it => it.str);
    chunks.push(strings.join("\n"));
  }
  return chunks.join("\n");
}

/** Quiz (includes a time period question) */
function buildQuiz(seed) {
  const rng = mulberry32(seed ?? Date.now());

  // 18 multiple-choice + 3 typed = 21 total (mostly MC, super in-depth).
  // We lightly shuffle only the "indirect/random" prompt so it stays fresh.
  const indirect = [
    { id:"vibe_random", type:"mc", prompt:"Random vibe question: pick a non-movie vibe:", options:[
      {k:"1", label:"Rainy window + tea + thinking", vec:{ contemplative:0.7, pace_slow:0.7 }},
      {k:"2", label:"Neon city + insomnia + secrets", vec:{ weirdness:0.6, intensity:0.5, darkness:0.4 }},
      {k:"3", label:"Cooking montage + good energy", vec:{ humor:0.7, darkness:-0.1 }},
      {k:"4", label:"Long walk + nostalgia + tenderness", vec:{ romance:0.5, emotional:0.6, pace_slow:0.5 }},
      {k:"5", label:"Road trip + chaos + momentum", vec:{ action:0.6, intensity:0.6, pace_slow:-0.2 }},
    ]},
    { id:"odd_one_out", type:"mc", prompt:"Random: pick the *odd one out* (your brain is craving the opposite):", options:[
      {k:"1", label:"Soft + warm + forgiving", vec:{ darkness:-0.2, intensity:-0.1, emotional:0.2 }},
      {k:"2", label:"Tense + tight + precise", vec:{ intensity:0.6, pace_slow:-0.1 }},
      {k:"3", label:"Weird + symbolic + dreamlike", vec:{ weirdness:0.7, contemplative:0.4 }},
      {k:"4", label:"Romantic + yearning + intimate", vec:{ romance:0.7, emotional:0.4 }},
      {k:"5", label:"Big momentum + spectacle", vec:{ action:0.7, intensity:0.6, pace_slow:-0.2 }},
    ]},
  ];
  shuffleInPlace(indirect, rng);

  const questions = [
    { id:"energy", type:"mc", prompt:"1) Right now, your energy level is…", options:[
      {k:"1", label:"Low energy: calm / cozy / minimal stress", vec:{ pace_slow:0.8, intensity:0.1 }},
      {k:"2", label:"Medium-low: engaged but not overwhelmed", vec:{ pace_slow:0.6, intensity:0.3 }},
      {k:"3", label:"Medium-high: momentum is good", vec:{ pace_slow:0.4, intensity:0.5 }},
      {k:"4", label:"High: intensity / adrenaline", vec:{ pace_slow:0.2, intensity:0.8, action:0.4 }},
    ]},
    { id:"intensity_cap", type:"mc", prompt:"2) How intense can tonight get (stress, tension, dread)?", options:[
      {k:"1", label:"Keep it gentle", cap:0.35, vec:{ intensity:0.35 }},
      {k:"2", label:"Some tension is fine", cap:0.55, vec:{ intensity:0.55 }},
      {k:"3", label:"I can handle a lot", cap:0.75, vec:{ intensity:0.75 }},
      {k:"4", label:"No limit", cap:1.0, vec:{ intensity:1.0 }},
    ]},
    { id:"dark_cap", type:"mc", prompt:"3) Darkness level (bleak themes, dread, cruelty)?", options:[
      {k:"1", label:"Minimal darkness", cap:0.25, vec:{ darkness:0.2 }},
      {k:"2", label:"Light-to-medium", cap:0.5, vec:{ darkness:0.35 }},
      {k:"3", label:"Dark is fine", cap:0.75, vec:{ darkness:0.6 }},
      {k:"4", label:"Bring on the abyss", cap:1.0, vec:{ darkness:0.9 }},
    ]},
    { id:"fear", type:"mc", prompt:"4) Fear tolerance (separate from ‘darkness’):", options:[
      {k:"1", label:"None. No scary.", vec:{ horror:-0.8, intensity:-0.2 }},
      {k:"2", label:"Mild only.", vec:{ horror:0.1 }},
      {k:"3", label:"Scary is okay.", vec:{ horror:0.45, darkness:0.2 }},
      {k:"4", label:"Full horror welcome.", vec:{ horror:0.85, darkness:0.3, intensity:0.2 }},
    ]},
    { id:"weirdness", type:"mc", prompt:"5) How weird can it get (surreal, symbolic, mind-bendy)?", options:[
      {k:"1", label:"Not weird", vec:{ weirdness:0.05 }},
      {k:"2", label:"A little weird", vec:{ weirdness:0.25 }},
      {k:"3", label:"Pretty weird", vec:{ weirdness:0.55 }},
      {k:"4", label:"Full-on fever dream", vec:{ weirdness:0.9 }},
    ]},
    { id:"brain_mode", type:"mc", prompt:"6) Brain mode tonight:", options:[
      {k:"1", label:"Turn brain off", vec:{ contemplative:-0.2, pace_slow:-0.1, humor:0.2 }},
      {k:"2", label:"Balanced", vec:{ contemplative:0.25 }},
      {k:"3", label:"Puzzle me", vec:{ weirdness:0.35, contemplative:0.35, intensity:0.2 }},
      {k:"4", label:"Destroy me philosophically", vec:{ contemplative:0.8, emotional:0.4, darkness:0.2 }},
    ]},
    { id:"attention", type:"mc", prompt:"7) Attention span / pacing preference:", options:[
      {k:"1", label:"Short scenes / fast moving", vec:{ pace_slow:-0.25, action:0.35 }},
      {k:"2", label:"Normal pacing", vec:{ pace_slow:0.3 }},
      {k:"3", label:"Long takes are fine", vec:{ pace_slow:0.65, contemplative:0.35 }},
      {k:"4", label:"Slow cinema me", vec:{ pace_slow:0.9, contemplative:0.6 }},
    ]},
    { id:"dialogue_vs_visuals", type:"mc", prompt:"8) Dialogue vs visuals:", options:[
      {k:"1", label:"Talky", vec:{ contemplative:0.25 }},
      {k:"2", label:"Balanced", vec:{ contemplative:0.35 }},
      {k:"3", label:"Visual-first", vec:{ contemplative:0.55, weirdness:0.2 }},
      {k:"4", label:"Experimental", vec:{ weirdness:0.55, contemplative:0.6 }},
    ]},
    { id:"humor", type:"mc", prompt:"9) Humor level?", options:[
      {k:"1", label:"Serious only", vec:{ humor:0.0 }},
      {k:"2", label:"Light moments okay", vec:{ humor:0.25 }},
      {k:"3", label:"Frequent humor", vec:{ humor:0.6 }},
      {k:"4", label:"Funny as a feature", vec:{ humor:0.9 }},
    ]},
    { id:"romance", type:"mc", prompt:"10) Romance appetite right now?", options:[
      {k:"1", label:"None", vec:{ romance:0.0 }},
      {k:"2", label:"Side-dish", vec:{ romance:0.25 }},
      {k:"3", label:"Meaningful romance", vec:{ romance:0.6 }},
      {k:"4", label:"Romance is central", vec:{ romance:0.9 }},
    ]},
    { id:"character_vibe", type:"mc", prompt:"11) Character vibe you want:", options:[
      {k:"1", label:"Likable / comforting", vec:{ darkness:-0.15, intensity:-0.1, emotional:0.25 }},
      {k:"2", label:"Messy humans", vec:{ emotional:0.45, darkness:0.15 }},
      {k:"3", label:"Morally gray", vec:{ darkness:0.4, intensity:0.2 }},
      {k:"4", label:"Monsters welcome", vec:{ darkness:0.55, horror:0.25, weirdness:0.2 }},
    ]},
    { id:"ending", type:"mc", prompt:"12) Ending type:", options:[
      {k:"1", label:"Happy / hopeful", vec:{ darkness:-0.2, emotional:0.2 }},
      {k:"2", label:"Bittersweet", vec:{ emotional:0.45, darkness:0.1 }},
      {k:"3", label:"Bleak", vec:{ darkness:0.55, emotional:0.35 }},
      {k:"4", label:"Ambiguous", vec:{ contemplative:0.55, weirdness:0.2 }},
      {k:"5", label:"No preference", vec:{}},
    ]},
    { id:"era", type:"mc", prompt:"13) Time period mood: what era do you want your pick from?", options:[
      {k:"1", label:"1930–50 (classic)", era:["1930-50"]},
      {k:"2", label:"1960s", era:["60s"]},
      {k:"3", label:"1970s", era:["70s"]},
      {k:"4", label:"1980s", era:["80s"]},
      {k:"5", label:"1990s", era:["90s"]},
      {k:"6", label:"2000s", era:["2000s"]},
      {k:"7", label:"2010s", era:["2010s"]},
      {k:"8", label:"2020s", era:["2020s"]},
      {k:"9", label:"No preference", era:["any"]},
    ]},
    { id:"genre_anchor", type:"mc", prompt:"14) If you had to pick ONE lane tonight:", options:[
      {k:"1", label:"Smart-but-lighter", section:"ACCESSIBLE MOVIES (SMART BUT LIGHTER)"},
      {k:"2", label:"Emotional drama", section:"EMOTIONAL / DRAMA"},
      {k:"3", label:"Psych thriller / mind-bender", section:"PSYCHOLOGICAL THRILLERS / MIND-BENDERS"},
      {k:"4", label:"Sci-fi", section:"SCI-FI"},
      {k:"5", label:"Fantasy / magical realism", section:"FANTASY / MAGICAL REALISM"},
      {k:"6", label:"Crime / noir / mystery", section:"CRIME / NOIR / MYSTERY"},
      {k:"7", label:"Cinematic romance", section:"CINEMATIC ROMANCE"},
      {k:"8", label:"Surreal / symbolic", section:"SURREALISM"},
      {k:"9", label:"War", section:"WAR FILMS"},
      {k:"10", label:"Animation", section:"ANIMATION"},
    ]},
    { id:"social_mode", type:"mc", prompt:"15) Social mode:", options:[
      {k:"1", label:"Alone", vec:{ contemplative:0.2 }},
      {k:"2", label:"With friends", vec:{ humor:0.35, intensity:0.1 }},
      {k:"3", label:"With family", vec:{ darkness:-0.2, intensity:-0.1, humor:0.2 }},
      {k:"4", label:"Date night", vec:{ romance:0.45, emotional:0.2 }},
    ]},
    { id:"problematic", type:"mc", prompt:"16) Some films are flagged as ‘problematic’. Include them tonight?", options:[
      {k:"1", label:"Yes (include)", allow:true},
      {k:"2", label:"No (exclude)", allow:false},
    ]},
    { id:"commitment", type:"mc", prompt:"17) Commitment level:", options:[
      {k:"1", label:"Single film only (no series)", series:false},
      {k:"2", label:"Series is okay", series:true},
    ]},
    // Indirect/random: 2 questions, shuffled order
    indirect[0],
    indirect[1],

    // Typed questions
    { id:"mood_words", type:"text", prompt:"(Type) 18) Type 3–6 words for your current mood (e.g., ‘tired, lonely, hopeful’):" },
    { id:"after_feel", type:"text", prompt:"(Type) 19) What do you want to feel AFTER the movie? (1 sentence):" },
    { id:"avoid", type:"text", prompt:"(Type) 20) Anything you want to avoid tonight? (topics/feelings/genres; optional):" },
  ];

  return questions;
}

function mulberry32(a) {
  return function() {
    let t = a += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
}
function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function yearToEra(y) {
  if (!y) return "na";
  if (y < 1960) return "1930-50";
  if (y < 1970) return "60s";
  if (y < 1980) return "70s";
  if (y < 1990) return "80s";
  if (y < 2000) return "90s";
  if (y < 2010) return "2000s";
  if (y < 2020) return "2010s";
  return "2020s";
}

function isSeries(m) {
  return (m.section || "").toUpperCase().includes("TELEVISION") || (m.raw || "").toUpperCase().includes("SEASON");
}

function buildUserProfile(answers) {
  const profile = {
    vec: emptyVec(),
    sectionBias: {},
    allowProblematic: false,
    allowSeries: false,
    eraPref: ["any"],
    intensityCap: null,
    darknessCap: null,
    avoidText: "",
  };

  for (const [qid, val] of Object.entries(answers)) {
    if (qid === "mood_words") addInto(profile.vec, textToVec(val), 1);
    if (qid === "after_feel") addInto(profile.vec, textToVec(val), 1);
    if (qid === "avoid") profile.avoidText = (val || "").toLowerCase();
  }

  // Apply MC mappings based on stored option payloads
  const quiz = state.quiz;
  for (const q of quiz) {
    const pick = answers[q.id];
    if (!pick) continue;
    if (q.type !== "mc") continue;
    const opt = q.options.find(o => o.k === pick);
    if (!opt) continue;

    if (opt.vec) addInto(profile.vec, opt.vec, 1);
    if (q.id === "genre_anchor" && opt.section) profile.sectionBias[opt.section] = (profile.sectionBias[opt.section] ?? 0) + 0.35;
    if (q.id === "problematic") profile.allowProblematic = Boolean(opt.allow);
    if (q.id === "commitment") profile.allowSeries = Boolean(opt.series);
    if (q.id === "era") profile.eraPref = opt.era || ["any"];
    if (q.id === "intensity_cap") profile.intensityCap = opt.cap ?? null;
    if (q.id === "dark_cap") profile.darknessCap = opt.cap ?? null;
  }

  profile.vec = normalizeVec(profile.vec);
  return profile;
}

function sectionBonus(sectionBias, movie) {
  let b = 0;
  for (const [sec, w] of Object.entries(sectionBias)) {
    if (sec === movie.section) b += w;
    else if ((movie.section || "").includes(sec)) b += w * 0.6;
  }
  return b;
}

function capFilterOk(profile, mvVec) {
  if (profile.intensityCap != null && (mvVec.intensity ?? 0) > profile.intensityCap + 0.15) return false;
  if (profile.darknessCap != null && (mvVec.darkness ?? 0) > profile.darknessCap + 0.15) return false;
  return true;
}

function avoidFilterOk(profile, movie) {
  const t = (movie.description || "").toLowerCase() + " " + (movie.section || "").toLowerCase();
  const a = profile.avoidText || "";
  if (!a.trim()) return true;
  // super simple: if avoid word appears, skip
  const tokens = a.split(/[,;]/).map(x => x.trim()).filter(Boolean);
  for (const tok of tokens) {
    if (tok.length >= 4 && t.includes(tok)) return false;
  }
  return true;
}

function eraFilterOk(profile, movie) {
  const pref = profile.eraPref || ["any"];
  if (pref.includes("any")) return true;
  const era = yearToEra(movie.year);
  return pref.includes(era);
}

function recommend(profile, movies, topN=6) {
  const scored = [];
  for (const m of movies) {
    if (!profile.allowProblematic && m.problematic) continue;
    if (!profile.allowSeries && isSeries(m)) continue;
    if (!eraFilterOk(profile, m)) continue;
    if (!avoidFilterOk(profile, m)) continue;

    const mvVec = movieVec(m);
    if (!capFilterOk(profile, mvVec)) continue;

    const sim = cosineSim(profile.vec, mvVec);
    const score = sim + sectionBonus(profile.sectionBias, m);
    scored.push({ m, score, mvVec });
  }
  scored.sort((a,b) => b.score - a.score);
  return scored.slice(0, topN);
}

function reason(profile, mvVec, movie) {
  const diffs = FEATURE_KEYS.map(k => [k, Math.abs((profile.vec[k]??0) - (mvVec[k]??0))]);
  diffs.sort((a,b)=>a[1]-b[1]);
  const best = diffs.slice(0,3).map(x=>x[0]);
  const labels = {
    intensity:"intensity",
    darkness:"darkness",
    pace_slow:"pace (slower)",
    weirdness:"weirdness",
    romance:"romance",
    humor:"humor",
    action:"momentum/action",
    emotional:"emotional weight",
    contemplative:"contemplative vibe",
    horror:"horror edge",
  };
  return `Matches your: ${best.map(k=>labels[k]||k).join(", ")}.`;
}

// ---------------- UI wiring ----------------

function setStatus(el, msg) { el.textContent = msg; }

function toast(msg) {
  const t = $("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 1600);
}


function updateMovieCount() {
  const pill = $("movieCountPill");
  if (!state.movies.length) { pill.textContent = "No list loaded"; return; }
  pill.textContent = `Loaded ${state.movies.length} entries ✨`;
  $("startQuizBtn").disabled = false;
}

function savePdfUrl() {
  const url = ($("pdfUrl").value || "").trim();
  if (!url) return;
  localStorage.setItem("m2m_pdf_url", url);
  setStatus($("urlStatus"), "Saved."); toast("Saved ✨");
}

async function loadFromUrl() {
  const url = ($("pdfUrl").value || "").trim();
  if (!url) { setStatus($("urlStatus"), "Paste a direct PDF URL."); return; }
  setStatus($("urlStatus"), "Downloading…");
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) { setStatus($("urlStatus"), `Failed: ${res.status}`); return; }
  const buf = await res.arrayBuffer();
  await loadPdfArrayBuffer(buf);
  setStatus($("urlStatus"), "Loaded.");
}

async function loadFromFile() {
  const file = $("pdfFile").files?.[0];
  if (!file) { setStatus($("fileStatus"), "Pick a PDF first."); return; }
  setStatus($("fileStatus"), "Reading…");
  const buf = await file.arrayBuffer();
  await loadPdfArrayBuffer(buf);
  setStatus($("fileStatus"), "Loaded.");
}

async function loadPdfArrayBuffer(buf) {
  const text = await pdfToText(buf);
  state.movies = parseMoviesFromText(text);
  updateMovieCount();
}

function renderQuestion() {
  const q = state.quiz[state.qIndex];
  $("quizProgress").textContent = `Question ${state.qIndex + 1} of ${state.quiz.length}`;
  const pb = $("progressBar");
  if (pb) pb.style.width = `${Math.round(((state.qIndex + 1) / state.quiz.length) * 100)}%`;
  const host = $("questionHost");
  host.innerHTML = "";

  const prompt = document.createElement("div");
  prompt.className = "qprompt";
  prompt.textContent = q.prompt;
  host.appendChild(prompt);

  if (q.type === "mc") {
    const options = document.createElement("div");
    options.className = "options";

    const current = state.answers[q.id] ?? null;

    for (const opt of q.options) {
      const label = document.createElement("label");
      label.className = "opt";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = q.id;
      input.value = opt.k;
      if (current === opt.k) input.checked = true;

      const text = document.createElement("div");
      text.textContent = `${opt.k}) ${opt.label}`;

      label.appendChild(input);
      label.appendChild(text);
      options.appendChild(label);
    }
    host.appendChild(options);
    const hint = document.createElement("div");
    hint.className = "small";
    hint.textContent = "Tap one option to continue.";
    host.appendChild(hint);
  } else {
    const ta = document.createElement("textarea");
    ta.rows = 3;
    ta.placeholder = "Type here…";
    ta.value = state.answers[q.id] ?? "";
    ta.addEventListener("input", () => { state.answers[q.id] = ta.value; });
    host.appendChild(ta);
  }

  $("backBtn").disabled = state.qIndex === 0;
  $("nextBtn").textContent = state.qIndex === state.quiz.length - 1 ? "See match" : "Next";
}

function captureAnswerForCurrent() {
  const q = state.quiz[state.qIndex];
  if (q.type === "mc") {
    const checked = document.querySelector(`input[name="${q.id}"]:checked`);
    if (!checked) return false;
    state.answers[q.id] = checked.value;
    return true;
  }
  // text answers captured live
  return true;
}

function startQuiz() {
  state.quiz = buildQuiz();
  state.qIndex = 0;
  state.answers = {};
  $("quizCard").hidden = false;
  $("resultCard").hidden = true;
  renderQuestion();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function goNext() {
  if (!captureAnswerForCurrent()) return;
  if (state.qIndex < state.quiz.length - 1) {
    state.qIndex += 1;
    renderQuestion();
    return;
  }
  showResult();
}

function goBack() {
  if (state.qIndex > 0) {
    state.qIndex -= 1;
    renderQuestion();
  }
}

function showResult(reroll=false) {
  const profile = buildUserProfile(state.answers);
  let picks = state.lastResultPool;
  if (!reroll) {
    picks = recommend(profile, state.movies, 8);
    state.lastResultPool = picks;
  }
  if (!picks.length) {
    $("resultHost").innerHTML = `<p class="muted">No matches after your constraints. Try loosening intensity/darkness or era preference.</p>`;
  } else {
    const best = reroll ? picks[Math.floor(Math.random()*Math.min(5, picks.length))] : picks[0];
    const m = best.m;
    const era = m.year ? yearToEra(m.year) : "unknown era";
    const star = m.problematic ? "<span class='tag'>problematic-flag</span>" : "";
    const why = reason(profile, best.mvVec, m);
    const backups = picks.slice(1, 6).map(x => `<li>${escapeHtml(x.m.title)}${x.m.year ? ` (${x.m.year})` : ""}</li>`).join("");


    // tiny "confetti" without libraries
    const burst = document.createElement("div");
    burst.style.position = "fixed";
    burst.style.left = "50%";
    burst.style.top = "18px";
    burst.style.transform = "translateX(-50%)";
    burst.style.fontSize = "22px";
    burst.style.zIndex = "9999";
    burst.style.pointerEvents = "none";
    burst.textContent = "✨🎬✨";
    document.body.appendChild(burst);
    setTimeout(() => burst.remove(), 900);

    $("resultHost").innerHTML = `
      <h3 class="resultTitle">${escapeHtml(m.title)}${m.year ? ` (${m.year})` : ""} ${star}</h3>
      <div class="resultMeta">${escapeHtml(m.section)} • ${era}</div>
      <p class="resultDesc">${escapeHtml(m.description)}</p>
      <p class="muted"><strong>Why:</strong> ${escapeHtml(why)}</p>
      <p class="muted"><strong>Backups:</strong></p>
      <ol class="list">${backups}</ol>
    `;
  }

  $("quizCard").hidden = true;
  $("resultCard").hidden = false;
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function escapeHtml(s) {
  return (s || "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#039;" }[c]));
}

// Init
function init() {
  const savedUrl = localStorage.getItem("m2m_pdf_url");
  if (savedUrl) $("pdfUrl").value = savedUrl;

  $("saveUrlBtn").addEventListener("click", savePdfUrl);
  $("loadUrlBtn").addEventListener("click", () => loadFromUrl().catch(e => setStatus($("urlStatus"), String(e))));
  $("loadFileBtn").addEventListener("click", () => loadFromFile().catch(e => setStatus($("fileStatus"), String(e))));
  $("startQuizBtn").addEventListener("click", startQuiz);
  $("nextBtn").addEventListener("click", goNext);
  $("backBtn").addEventListener("click", goBack);
  $("restartBtn").addEventListener("click", startQuiz);
  $("rerollBtn").addEventListener("click", () => showResult(true));
}

init();
