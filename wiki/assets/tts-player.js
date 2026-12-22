/* Ledor de Textos (Text-to-Speech) 100% front-end — Voz original pré-gravada + Web Speech API */
(function () {
  "use strict";

  /* =========================================================================
   * 1. Constantes, Storage e Utilitários
   * ========================================================================= */
  const STORAGE_KEY_SETTINGS = "wiki_tts_settings_v2";
  const STORAGE_KEY_PROGRESS = "wiki_tts_progress_v2";
  const SUPPORTED_RATES = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
  const MAX_CHUNK_LENGTH = 190;
  const CANCEL_SPEAK_DELAY_MS = 40;
  const ONLINE_WATCHDOG_MS = 3500;
  const ORIGINAL_VOICE_URI = "prerecorded:original";

  const RECOVERABLE_SPEECH_ERRORS = new Set([
    "network",
    "synthesis-failed",
    "synthesis-unavailable",
    "audio-busy",
    "voice-unavailable",
    "language-unavailable",
  ]);

  const IGNORED_SPEECH_ERRORS = new Set(["canceled", "interrupted"]);

  // Abreviações comuns em português e textos jurídicos protegidas contra quebra de frase
  const PT_ABBREVIATIONS = new Set([
    "art",
    "arts",
    "inc",
    "incs",
    "par",
    "pars",
    "pag",
    "pags",
    "pág",
    "págs",
    "ex",
    "exs",
    "dr",
    "dra",
    "drs",
    "dras",
    "sr",
    "sra",
    "srs",
    "sras",
    "prof",
    "profa",
    "profs",
    "profas",
    "etc",
    "cf",
    "obs",
    "vol",
    "cap",
    "p",
    "pp",
    "ed",
    "ref",
    "seg",
    "segs",
    "min",
    "max",
    "máx",
    "aprox",
    "tel",
    "av",
    "r",
    "ltda",
    "cia",
    "n",
    "no",
    "nº",
    "nro",
    "fl",
    "fls",
    "rel",
    "des",
    "proc",
    "ac",
    "stf",
    "stj",
    "tcu",
    "lc",
    "cf/88",
  ]);

  function getRootPrefix() {
    const attr = document.documentElement.getAttribute("data-root-prefix") || "";
    return attr === "/" ? "" : attr;
  }

  function getCurrentPageId() {
    const article = document.querySelector("article.wiki-content");
    if (article) {
      const pid = article.getAttribute("data-page-id");
      if (pid) return pid;
    }
    return window.location.pathname || "pagina";
  }

  function safeReadJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function safeWriteJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (_err) {
      // Ignora indisponibilidade de localStorage
    }
  }

  function getPageStorageId() {
    const pathname = window.location.pathname || "/";
    const hash = window.location.hash || "";
    if (hash.startsWith("#/")) {
      return pathname + hash;
    }
    return pathname;
  }

  function isPortugueseVoice(voice) {
    if (!voice || !voice.lang) return false;
    const lang = String(voice.lang).toLowerCase().replace("_", "-");
    return lang === "pt-br" || lang === "pt" || lang.startsWith("pt-");
  }

  function isPtBrVoice(voice) {
    if (!voice || !voice.lang) return false;
    const lang = String(voice.lang).toLowerCase().replace("_", "-");
    return lang === "pt-br";
  }

  function voiceScore(voice) {
    let score = 0;
    const name = String(voice.name || "").toLowerCase();
    if (isPtBrVoice(voice)) score += 100;
    else if (isPortugueseVoice(voice)) score += 50;
    if (voice.default) score += 10;
    if (name.includes("google") && !voice.localService) score += 25;
    if (name.includes("natural")) score += 22;
    if (name.includes("daniel")) score += 18;
    if (name.includes("maria") || name.includes("francisca") || name.includes("antonio")) {
      score += 15;
    }
    return score;
  }

  function sortVoices(voices) {
    return voices.slice().sort((a, b) => {
      const diff = voiceScore(b) - voiceScore(a);
      if (diff !== 0) return diff;
      return String(a.name || "").localeCompare(String(b.name || ""), "pt-BR");
    });
  }

  /* =========================================================================
   * 2. Extrator/Limpador de Blocos do DOM e Chunker Interno
   *    (Espelhado exatamente pelo script Python gerar_audios_tts.py)
   * ========================================================================= */
  const IGNORED_ANCESTOR_SELECTOR = [
    "[data-tts-ignore]",
    "nav",
    "header",
    "aside",
    "footer",
    ".wiki-header",
    ".wiki-sidebar",
    "#glossary-tooltip",
    ".breadcrumb",
    ".lesson-toolbar",
    "#progress-dashboard",
    ".quiz-container",
    ".personal-notes",
    ".page-pager",
    ".glossary-backlinks",
    ".toc",
    ".table-of-contents",
    ".edit-link",
    "pre",
    "code",
    "script",
    "style",
    "noscript",
    "template",
  ].join(", ");

  const IGNORED_INLINE_SELECTOR = [
    "[data-tts-ignore]",
    "[aria-hidden='true']",
    "pre",
    "code",
    "script",
    "style",
    "sup",
    "button",
    "input",
    "textarea",
    "select",
    "svg",
  ].join(", ");

  function getMainContainer() {
    return (
      document.querySelector("article.wiki-content") ||
      document.querySelector("main") ||
      document.body
    );
  }

  function extractCleanText(element) {
    const clone = element.cloneNode(true);

    if (clone.tagName === "LI") {
      clone.querySelectorAll("ul, ol").forEach((nestedList) => nestedList.remove());
    }

    clone.querySelectorAll(IGNORED_INLINE_SELECTOR).forEach((el) => el.remove());

    const raw = clone.textContent || "";
    return raw
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    if (el.closest("[hidden]")) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return true;
  }

  function extractReadableBlocks() {
    const container = getMainContainer();
    if (!container) return [];

    const explicitBlocks = Array.from(container.querySelectorAll("[data-tts-block]"));
    const candidates =
      explicitBlocks.length > 0
        ? explicitBlocks
        : Array.from(container.querySelectorAll("h1, h2, h3, h4, p, li, blockquote"));

    const blocks = [];

    for (const el of candidates) {
      if (!isElementVisible(el)) continue;
      if (el.closest(IGNORED_ANCESTOR_SELECTOR)) continue;

      if (explicitBlocks.length === 0) {
        if (el.tagName === "BLOCKQUOTE" && el.querySelector("p, li, h1, h2, h3, h4")) {
          continue;
        }
        if (el.tagName === "P") {
          const parentLi = el.closest("li");
          if (parentLi && container.contains(parentLi) && !parentLi.closest(IGNORED_ANCESTOR_SELECTOR)) {
            continue;
          }
        }
      }

      const text = extractCleanText(el);
      if (!text || !/[0-9A-Za-zÀ-ÖØ-öø-ÿ]/.test(text)) continue;

      blocks.push({
        element: el,
        text,
        chunks: splitIntoSpeechChunks(text, MAX_CHUNK_LENGTH),
      });
    }

    return blocks;
  }

  function isProtectedAbbreviation(segmentBeforeDot) {
    const match = segmentBeforeDot.match(/([A-Za-zÀ-ÖØ-öø-ÿº°/]+)$/);
    if (!match) return false;
    const token = match[1].toLowerCase();
    if (PT_ABBREVIATIONS.has(token)) return true;
    if (token.length === 1) return true;
    return false;
  }

  function splitSentencesProtectingAbbreviations(text) {
    const sentences = [];
    let buffer = "";
    const len = text.length;

    for (let i = 0; i < len; i++) {
      const ch = text[i];
      buffer += ch;

      const isEndPunct = ch === "." || ch === "!" || ch === "?" || ch === ";" || ch === ":";
      if (!isEndPunct) continue;

      const next = i + 1 < len ? text[i + 1] : "";
      const nextIsBoundary = next === "" || /\s/.test(next) || next === ")" || next === '"' || next === "”" || next === "'";

      if (!nextIsBoundary) continue;

      if (next === ")" || next === '"' || next === "”" || next === "'") {
        buffer += next;
        i += 1;
        const afterClose = i + 1 < len ? text[i + 1] : "";
        if (afterClose !== "" && !/\s/.test(afterClose)) continue;
      }

      if (ch === ".") {
        if (text[i + 1] === "." || text[i - 1] === ".") continue;
        const withoutDot = buffer.slice(0, -1).trimEnd();
        if (isProtectedAbbreviation(withoutDot)) continue;
      }

      const trimmed = buffer.trim();
      if (trimmed) sentences.push(trimmed);
      buffer = "";
    }

    const tail = buffer.trim();
    if (tail) sentences.push(tail);

    return sentences;
  }

  function splitLongSegment(segment, maxLen) {
    if (segment.length <= maxLen) return [segment];

    const parts = [];
    let remaining = segment.trim();

    while (remaining.length > maxLen) {
      const slice = remaining.slice(0, maxLen + 1);
      let cut = Math.max(slice.lastIndexOf(", "), slice.lastIndexOf(" — "), slice.lastIndexOf(" - "));
      if (cut >= Math.floor(maxLen * 0.45)) {
        cut += 1;
      } else {
        cut = slice.lastIndexOf(" ");
      }
      if (cut <= 0) {
        cut = maxLen;
      }
      const head = remaining.slice(0, cut).trim();
      if (head) parts.push(head);
      remaining = remaining.slice(cut).trim();
    }

    if (remaining) parts.push(remaining);
    return parts;
  }

  function splitIntoSpeechChunks(text, maxLen) {
    const clean = String(text || "").trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];

    const sentences = splitSentencesProtectingAbbreviations(clean);
    const chunks = [];
    let current = "";

    for (const sentence of sentences) {
      if (sentence.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = "";
        }
        const subparts = splitLongSegment(sentence, maxLen);
        for (const sub of subparts) {
          chunks.push(sub);
        }
        continue;
      }

      if (!current) {
        current = sentence;
      } else if (current.length + 1 + sentence.length <= maxLen) {
        current = current + " " + sentence;
      } else {
        chunks.push(current);
        current = sentence;
      }
    }

    if (current) chunks.push(current);
    return chunks.length > 0 ? chunks : [clean];
  }

  /* =========================================================================
   * 3A. Provider 1: PreRecordedAudioProvider ("Voz original" pré-gravada)
   *     Lê window.WIKI_AUDIO_MANIFEST (funciona via file://, localhost e GitHub Pages)
   * ========================================================================= */
  class PreRecordedAudioProvider {
    constructor() {
      this.id = "prerecorded-audio";
      this.label = "Voz original";
      this._audioEl = null;
      this._preloadEl = null;
      this._currentRate = 1.0;
    }

    _getManifestEntry(pageId) {
      const manifest = window.WIKI_AUDIO_MANIFEST;
      if (!manifest || !manifest.pages || typeof manifest.pages !== "object") {
        return null;
      }
      const entry = manifest.pages[pageId];
      if (!entry || !Array.isArray(entry.files) || entry.files.length === 0) {
        return null;
      }
      return entry;
    }

    hasAudioForPage(pageId) {
      return Boolean(this._getManifestEntry(pageId));
    }

    getVoiceLabelForPage(pageId) {
      const entry = this._getManifestEntry(pageId);
      if (!entry) return "Voz original";
      return entry.voiceLabel ? `Voz original (${entry.voiceLabel})` : "Voz original";
    }

    getFileUrlForBlock(pageId, blockIndex) {
      const entry = this._getManifestEntry(pageId);
      if (!entry) return null;
      const rel = entry.files[blockIndex];
      if (!rel) return null;
      return getRootPrefix() + "assets/audio/" + rel;
    }

    isReady(pageId) {
      return this.hasAudioForPage(pageId || getCurrentPageId());
    }

    getVoices(pageId) {
      const pid = pageId || getCurrentPageId();
      if (!this.hasAudioForPage(pid)) return [];
      return [
        {
          uri: ORIGINAL_VOICE_URI,
          name: this.getVoiceLabelForPage(pid),
          lang: "pt-BR",
          isPreRecorded: true,
        },
      ];
    }

    setLiveRate(rate) {
      const safeRate = Math.min(2.0, Math.max(0.5, Number(rate) || 1.0));
      this._currentRate = safeRate;
      if (this._audioEl) {
        this._audioEl.playbackRate = safeRate;
      }
    }

    preloadBlock(pageId, blockIndex) {
      const url = this.getFileUrlForBlock(pageId, blockIndex);
      if (!url) return;
      try {
        const pre = new window.Audio();
        pre.preload = "auto";
        pre.src = url;
        this._preloadEl = pre;
      } catch (_err) {
        // Prefetch opcional
      }
    }

    stop() {
      if (this._audioEl) {
        try {
          this._audioEl.onplay = null;
          this._audioEl.onended = null;
          this._audioEl.onerror = null;
          this._audioEl.pause();
          this._audioEl.src = "";
        } catch (_err) {
          // Ignora
        }
        this._audioEl = null;
      }
      if (this._preloadEl) {
        try {
          this._preloadEl.pause();
          this._preloadEl.src = "";
        } catch (_err) {
          // Ignora
        }
        this._preloadEl = null;
      }
    }

    speakBlock(url, options) {
      const opts = options || {};
      const signal = opts.signal;

      this.stop();
      if (!url) {
        if (opts.onError) opts.onError({ error: "audio-not-found", reason: "missing-url" });
        return;
      }

      const audio = new window.Audio();
      audio.src = url;
      this._currentRate = Math.min(2.0, Math.max(0.5, Number(opts.rate) || 1.0));
      audio.playbackRate = this._currentRate;
      if ("preservesPitch" in audio) audio.preservesPitch = true;

      this._audioEl = audio;

      let settled = false;

      audio.onplay = () => {
        if (signal && signal.aborted) return;
        if (opts.onStart) opts.onStart();
      };

      audio.onended = () => {
        if (settled || (signal && signal.aborted)) return;
        settled = true;
        if (this._audioEl === audio) this._audioEl = null;
        if (opts.onEnd) opts.onEnd();
      };

      audio.onerror = () => {
        if (settled || (signal && signal.aborted)) return;
        settled = true;
        if (this._audioEl === audio) this._audioEl = null;
        if (opts.onError) opts.onError({ error: "audio-load-failed", reason: "onerror" });
      };

      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch((err) => {
          if (settled || (signal && signal.aborted)) return;
          settled = true;
          if (this._audioEl === audio) this._audioEl = null;
          if (opts.onError) {
            opts.onError({
              error: err && err.name ? err.name : "play-rejected",
              reason: "play-rejected",
            });
          }
        });
      }
    }
  }

  /* =========================================================================
   * 3B. Provider 2: BrowserSpeechProvider (Web Speech API)
   * ========================================================================= */
  class BrowserSpeechProvider {
    constructor() {
      this.id = "browser-speech";
      this.label = "Navegador (grátis)";
      this._voices = [];
      this._listeners = new Set();
      this._speakTimer = null;
      this._watchdogTimer = null;
      this._activeUtterance = null;
      this._initVoices();
    }

    isSupported() {
      return (
        typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof window.SpeechSynthesisUtterance === "function"
      );
    }

    isReady() {
      return this.isSupported();
    }

    onVoicesChanged(callback) {
      this._listeners.add(callback);
      return () => this._listeners.delete(callback);
    }

    _notifyVoicesChanged() {
      this._listeners.forEach((fn) => {
        try {
          fn(this.getVoices());
        } catch (_err) {
          // Protege contra erro em listener
        }
      });
    }

    _refreshVoices() {
      if (!this.isSupported()) return [];
      const all = window.speechSynthesis.getVoices() || [];
      if (all.length > 0) {
        this._voices = all;
      }
      return this._voices;
    }

    _initVoices() {
      if (!this.isSupported()) return;

      this._refreshVoices();

      if (typeof window.speechSynthesis.addEventListener === "function") {
        window.speechSynthesis.addEventListener("voiceschanged", () => {
          this._refreshVoices();
          this._notifyVoicesChanged();
        });
      } else {
        window.speechSynthesis.onvoiceschanged = () => {
          this._refreshVoices();
          this._notifyVoicesChanged();
        };
      }

      [150, 500, 1200].forEach((delay) => {
        window.setTimeout(() => {
          const prevCount = this._voices.length;
          this._refreshVoices();
          if (this._voices.length !== prevCount || this._voices.length > 0) {
            this._notifyVoicesChanged();
          }
        }, delay);
      });
    }

    getVoices() {
      this._refreshVoices();
      const ptVoices = this._voices.filter(isPortugueseVoice);
      const source = ptVoices.length > 0 ? ptVoices : this._voices;
      return sortVoices(source);
    }

    getOnlineVoices() {
      return this.getVoices().filter((v) => v.localService === false);
    }

    getLocalVoices() {
      return this.getVoices().filter((v) => v.localService === true);
    }

    findVoiceByURI(uri) {
      if (!uri) return null;
      const voices = this.getVoices();
      return (
        voices.find((v) => v.voiceURI === uri) ||
        voices.find((v) => v.name === uri) ||
        null
      );
    }

    getDefaultLocalFallbackVoice() {
      const localVoices = this.getLocalVoices();
      if (localVoices.length === 0) return null;

      const danielPtBr = localVoices.find((v) => {
        const name = String(v.name || "").toLowerCase();
        return name.includes("daniel") && isPtBrVoice(v);
      });
      if (danielPtBr) return danielPtBr;

      const anyDaniel = localVoices.find((v) =>
        String(v.name || "").toLowerCase().includes("daniel")
      );
      if (anyDaniel) return anyDaniel;

      return localVoices[0];
    }

    _clearTimers() {
      if (this._speakTimer !== null) {
        window.clearTimeout(this._speakTimer);
        this._speakTimer = null;
      }
      if (this._watchdogTimer !== null) {
        window.clearTimeout(this._watchdogTimer);
        this._watchdogTimer = null;
      }
    }

    stop() {
      this._clearTimers();
      this._activeUtterance = null;
      if (this.isSupported()) {
        try {
          window.speechSynthesis.cancel();
        } catch (_err) {
          // Ignora
        }
      }
    }

    speakBlock(text, options) {
      const opts = options || {};
      const signal = opts.signal;

      if (!this.isSupported()) {
        if (opts.onError) opts.onError({ error: "synthesis-unavailable", reason: "unsupported" });
        return;
      }

      this._clearTimers();

      try {
        window.speechSynthesis.cancel();
      } catch (_err) {
        // Segue adiante
      }

      this._speakTimer = window.setTimeout(() => {
        this._speakTimer = null;
        if (signal && signal.aborted) return;

        const utterance = new window.SpeechSynthesisUtterance(text);
        this._activeUtterance = utterance;

        if (opts.voice) {
          utterance.voice = opts.voice;
          utterance.lang = opts.voice.lang || "pt-BR";
        } else {
          utterance.lang = "pt-BR";
        }

        const safeRate = Number.isFinite(opts.rate) ? opts.rate : 1.0;
        utterance.rate = Math.min(2.0, Math.max(0.5, safeRate));

        let started = false;
        let settled = false;

        const cleanup = () => {
          if (this._watchdogTimer !== null) {
            window.clearTimeout(this._watchdogTimer);
            this._watchdogTimer = null;
          }
          if (this._activeUtterance === utterance) {
            this._activeUtterance = null;
          }
        };

        utterance.onstart = () => {
          if (signal && signal.aborted) return;
          started = true;
          if (this._watchdogTimer !== null) {
            window.clearTimeout(this._watchdogTimer);
            this._watchdogTimer = null;
          }
          if (opts.onStart) opts.onStart();
        };

        utterance.onend = () => {
          cleanup();
          if (settled || (signal && signal.aborted)) return;
          settled = true;
          if (opts.onEnd) opts.onEnd();
        };

        utterance.onerror = (ev) => {
          cleanup();
          if (settled || (signal && signal.aborted)) return;
          const errCode = (ev && ev.error) || "synthesis-failed";
          if (IGNORED_SPEECH_ERRORS.has(errCode)) {
            settled = true;
            return;
          }
          settled = true;
          if (opts.onError) opts.onError({ error: errCode, reason: "onerror", event: ev });
        };

        if (opts.isOnlineVoice) {
          const timeoutMs = Number.isFinite(opts.watchdogMs)
            ? opts.watchdogMs
            : ONLINE_WATCHDOG_MS;
          this._watchdogTimer = window.setTimeout(() => {
            this._watchdogTimer = null;
            if (started || settled || (signal && signal.aborted)) return;
            settled = true;
            try {
              window.speechSynthesis.cancel();
            } catch (_err) {
              // Ignora
            }
            if (this._activeUtterance === utterance) {
              this._activeUtterance = null;
            }
            if (opts.onError) {
              opts.onError({ error: "network", reason: "watchdog-timeout" });
            }
          }, timeoutMs);
        }

        try {
          window.speechSynthesis.speak(utterance);
        } catch (err) {
          cleanup();
          if (!settled && !(signal && signal.aborted)) {
            settled = true;
            if (opts.onError) {
              opts.onError({ error: "synthesis-failed", reason: "exception", exception: err });
            }
          }
        }
      }, CANCEL_SPEAK_DELAY_MS);
    }
  }

  /* =========================================================================
   * 4. Controlador de Fila, Estado, Fallback e Persistência
   * ========================================================================= */
  class TTSController {
    constructor(preRecordedProvider, browserProvider) {
      this.preRecordedProvider = preRecordedProvider;
      this.browserProvider = browserProvider;
      this.pageStorageId = getPageStorageId();
      this.pageId = getCurrentPageId();
      this.blocks = [];

      const savedSettings = safeReadJson(STORAGE_KEY_SETTINGS, {});
      this.rate = SUPPORTED_RATES.includes(Number(savedSettings.rate))
        ? Number(savedSettings.rate)
        : 1.0;

      // Preferência salva pelo usuário para vozes do navegador (usada quando não há Voz original)
      this.savedBrowserVoiceURI =
        typeof savedSettings.browserVoiceURI === "string"
          ? savedSettings.browserVoiceURI
          : "";

      this.selectedVoiceURI = "";
      this.currentBlockIndex = 0;
      this.currentChunkIndex = 0;
      this.isPlaying = false;
      this.isDockOpen = true;

      this.onlineVoiceUnavailable = false;
      this.originalAudioUnavailable = false;
      this.bannerLevel = "none"; // "none" | "warning" | "error"
      this.bannerMessage = "";
      this.showRetryButton = false;
      this.retryButtonLabel = "Tentar novamente";

      this._runId = 0;
      this._abortController = null;
      this._listeners = new Set();

      this._loadBlocksAndProgress();
      this._resolveInitialVoiceForPage();
      this._bindGlobalEvents();
    }

    hasOriginalAudio() {
      return this.preRecordedProvider.hasAudioForPage(this.pageId);
    }

    onChange(fn) {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    _emit() {
      this._listeners.forEach((fn) => {
        try {
          fn(this);
        } catch (_err) {
          // Protege contra erro de UI
        }
      });
    }

    _saveSettings() {
      safeWriteJson(STORAGE_KEY_SETTINGS, {
        rate: this.rate,
        browserVoiceURI: this.savedBrowserVoiceURI,
      });
    }

    _saveProgress() {
      const map = safeReadJson(STORAGE_KEY_PROGRESS, {});
      map[this.pageStorageId] = this.currentBlockIndex;
      safeWriteJson(STORAGE_KEY_PROGRESS, map);
    }

    _loadBlocksAndProgress() {
      this.pageStorageId = getPageStorageId();
      this.pageId = getCurrentPageId();
      this.blocks = extractReadableBlocks();
      const progressMap = safeReadJson(STORAGE_KEY_PROGRESS, {});
      const savedIdx = Number(progressMap[this.pageStorageId]);
      if (
        Number.isInteger(savedIdx) &&
        savedIdx >= 0 &&
        savedIdx < this.blocks.length
      ) {
        this.currentBlockIndex = savedIdx;
      } else {
        this.currentBlockIndex = 0;
      }
      this.currentChunkIndex = 0;
    }

    _resolveInitialVoiceForPage() {
      // Quando houver áudio pré-gravado para esta página, "Voz original" é sempre a voz padrão
      if (this.hasOriginalAudio()) {
        this.selectedVoiceURI = ORIGINAL_VOICE_URI;
        return;
      }

      // Quando NÃO houver áudio pré-gravado, usa a voz escolhida pelo usuário no navegador
      if (this.savedBrowserVoiceURI) {
        const found = this.browserProvider.findVoiceByURI(this.savedBrowserVoiceURI);
        if (found) {
          this.selectedVoiceURI = found.voiceURI;
          return;
        }
      }

      const online = this.browserProvider.getOnlineVoices();
      const local = this.browserProvider.getLocalVoices();
      const chosen =
        (navigator.onLine && online.length > 0 ? online[0] : null) ||
        this.browserProvider.getDefaultLocalFallbackVoice() ||
        local[0] ||
        this.browserProvider.getVoices()[0];

      if (chosen) {
        this.selectedVoiceURI = chosen.voiceURI;
      }
    }

    _bindGlobalEvents() {
      if (this.browserProvider && typeof this.browserProvider.onVoicesChanged === "function") {
        this.browserProvider.onVoicesChanged(() => {
          if (!this.selectedVoiceURI || (!this.hasOriginalAudio() && this.selectedVoiceURI === ORIGINAL_VOICE_URI)) {
            this._resolveInitialVoiceForPage();
          } else if (
            this.selectedVoiceURI !== ORIGINAL_VOICE_URI &&
            !this.browserProvider.findVoiceByURI(this.selectedVoiceURI)
          ) {
            this._resolveInitialVoiceForPage();
          }
          this._emit();
        });
      }

      window.addEventListener("online", () => {
        if (this.onlineVoiceUnavailable || this.originalAudioUnavailable) {
          this.onlineVoiceUnavailable = false;
          this.originalAudioUnavailable = false;
          this.bannerLevel = "none";
          this.bannerMessage = "";
          this.showRetryButton = false;
          this._emit();
        }
      });

      const stopOnExit = () => {
        this._abortPlayback(false);
      };

      window.addEventListener("beforeunload", stopOnExit);
      window.addEventListener("pagehide", stopOnExit);

      const onRouteChange = () => {
        const nextStorageId = getPageStorageId();
        if (nextStorageId !== this.pageStorageId) {
          this._abortPlayback(true);
          this._loadBlocksAndProgress();
          this._resolveInitialVoiceForPage();
          this._emit();
        }
      };
      window.addEventListener("hashchange", onRouteChange);
      window.addEventListener("popstate", onRouteChange);
    }

    _abortPlayback(clearHighlight) {
      this._runId += 1;
      if (this._abortController) {
        try {
          this._abortController.abort();
        } catch (_err) {
          // Ignora
        }
        this._abortController = null;
      }
      this.preRecordedProvider.stop();
      this.browserProvider.stop();
      this.isPlaying = false;
      if (clearHighlight) {
        this._clearBlockHighlight();
      }
    }

    _clearBlockHighlight() {
      document.querySelectorAll(".tts-block-active").forEach((el) => {
        el.classList.remove("tts-block-active");
      });
    }

    _highlightCurrentBlock(shouldScroll) {
      this._clearBlockHighlight();
      const block = this.blocks[this.currentBlockIndex];
      if (!block || !block.element) return;
      block.element.classList.add("tts-block-active");
      if (shouldScroll) {
        const rect = block.element.getBoundingClientRect();
        const topMargin = 80;
        const bottomMargin = window.innerHeight - 100;
        if (rect.top < topMargin || rect.bottom > bottomMargin) {
          block.element.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    }

    openDock() {
      this.isDockOpen = true;
      this._emit();
    }

    closeDock() {
      this._abortPlayback(true);
      this.isDockOpen = false;
      this._emit();
    }

    toggleDock() {
      if (this.isDockOpen) {
        this.closeDock();
      } else {
        this.openDock();
      }
    }

    play() {
      if (this.blocks.length === 0) return;

      if (this.currentBlockIndex >= this.blocks.length) {
        this.currentBlockIndex = 0;
        this.currentChunkIndex = 0;
      }

      this.isDockOpen = true;
      this.isPlaying = true;
      this._speakCurrentSubchunk(true);
    }

    pause() {
      this._abortPlayback(false);
      this._highlightCurrentBlock(false);
      this._emit();
    }

    togglePlayPause() {
      if (this.isPlaying) {
        this.pause();
      } else {
        this.play();
      }
    }

    prevBlock() {
      if (this.blocks.length === 0) return;
      const wasPlaying = this.isPlaying;
      this._abortPlayback(false);
      this.currentBlockIndex = Math.max(0, this.currentBlockIndex - 1);
      this.currentChunkIndex = 0;
      this._saveProgress();
      this._highlightCurrentBlock(true);
      if (wasPlaying) {
        this.isPlaying = true;
        this._speakCurrentSubchunk(true);
      } else {
        this._emit();
      }
    }

    nextBlock() {
      if (this.blocks.length === 0) return;
      const wasPlaying = this.isPlaying;
      this._abortPlayback(false);
      this.currentBlockIndex = Math.min(
        this.blocks.length - 1,
        this.currentBlockIndex + 1
      );
      this.currentChunkIndex = 0;
      this._saveProgress();
      this._highlightCurrentBlock(true);
      if (wasPlaying) {
        this.isPlaying = true;
        this._speakCurrentSubchunk(true);
      } else {
        this._emit();
      }
    }

    jumpToBlock(index, autoPlay) {
      if (index < 0 || index >= this.blocks.length) return;
      this._abortPlayback(false);
      this.currentBlockIndex = index;
      this.currentChunkIndex = 0;
      this._saveProgress();
      this.isDockOpen = true;
      this._highlightCurrentBlock(true);
      if (autoPlay) {
        this.isPlaying = true;
        this._speakCurrentSubchunk(true);
      } else {
        this._emit();
      }
    }

    setRate(newRate) {
      const parsed = Number(newRate);
      if (!SUPPORTED_RATES.includes(parsed)) return;
      this.rate = parsed;
      this._saveSettings();

      if (this.isPlaying) {
        if (
          this.selectedVoiceURI === ORIGINAL_VOICE_URI &&
          this.hasOriginalAudio() &&
          !this.originalAudioUnavailable
        ) {
          this.preRecordedProvider.setLiveRate(parsed);
          this._emit();
        } else {
          this._speakCurrentSubchunk(false);
        }
      } else {
        this._emit();
      }
    }

    setVoice(voiceURI) {
      this.selectedVoiceURI = voiceURI || "";
      if (voiceURI && voiceURI !== ORIGINAL_VOICE_URI) {
        this.savedBrowserVoiceURI = voiceURI;
      }
      this.onlineVoiceUnavailable = false;
      this.originalAudioUnavailable = false;
      this.bannerLevel = "none";
      this.bannerMessage = "";
      this.showRetryButton = false;
      this._saveSettings();
      if (this.isPlaying) {
        this._speakCurrentSubchunk(false);
      } else {
        this._emit();
      }
    }

    retryOnlineVoice() {
      this.onlineVoiceUnavailable = false;
      this.originalAudioUnavailable = false;
      this.bannerLevel = "none";
      this.bannerMessage = "";
      this.showRetryButton = false;
      if (this.isPlaying) {
        this._speakCurrentSubchunk(false);
      } else {
        this._emit();
      }
    }

    _triggerOriginalAudioFallback(runId) {
      if (runId !== this._runId || !this.isPlaying) return;
      this.originalAudioUnavailable = true;
      this.bannerLevel = "warning";
      this.bannerMessage =
        "Áudio gravado indisponível neste navegador ou conexão — usando voz do navegador.";
      this.retryButtonLabel = "Tentar voz original";
      this.showRetryButton = true;
      this._emit();
      this._speakCurrentSubchunk(false, true);
    }

    _triggerLocalFallback(runId, customMessage, allowRetry) {
      if (runId !== this._runId || !this.isPlaying) return;

      const localFallback = this.browserProvider.getDefaultLocalFallbackVoice();
      this.onlineVoiceUnavailable = true;

      if (!localFallback) {
        this.isPlaying = false;
        this.bannerLevel = "error";
        this.bannerMessage =
          "Voz indisponível e nenhuma voz local offline encontrada.";
        this.showRetryButton = false;
        this._emit();
        return;
      }

      this.bannerLevel = "warning";
      this.bannerMessage =
        customMessage ||
        `Sem conexão com a voz online — usando voz local (${localFallback.name})`;
      this.retryButtonLabel = "Tentar voz online";
      this.showRetryButton = Boolean(allowRetry);
      this._emit();

      this._speakCurrentSubchunk(false, true);
    }

    _speakCurrentSubchunk(shouldScroll, forceBrowserFallback) {
      const block = this.blocks[this.currentBlockIndex];
      if (!block) {
        this.isPlaying = false;
        this._clearBlockHighlight();
        this._emit();
        return;
      }

      if (this.currentChunkIndex >= block.chunks.length) {
        this.currentChunkIndex = 0;
      }

      this._runId += 1;
      const myRunId = this._runId;
      if (this._abortController) {
        try {
          this._abortController.abort();
        } catch (_err) {
          // Ignora
        }
      }
      this._abortController =
        typeof window.AbortController === "function"
          ? new window.AbortController()
          : { aborted: false, abort() { this.aborted = true; } };
      const signal = this._abortController.signal || this._abortController;

      this.preRecordedProvider.stop();
      this.browserProvider.stop();

      this._saveProgress();
      this._highlightCurrentBlock(shouldScroll);

      // Caso 1: Voz original pré-gravada (1 arquivo por bloco)
      if (
        !forceBrowserFallback &&
        !this.originalAudioUnavailable &&
        this.selectedVoiceURI === ORIGINAL_VOICE_URI &&
        this.hasOriginalAudio()
      ) {
        const audioUrl = this.preRecordedProvider.getFileUrlForBlock(
          this.pageId,
          this.currentBlockIndex
        );

        if (audioUrl) {
          this.bannerLevel = "none";
          this.bannerMessage = "";
          this.showRetryButton = false;
          this._emit();

          this.preRecordedProvider.speakBlock(audioUrl, {
            rate: this.rate,
            signal,
            onStart: () => {
              if (myRunId !== this._runId) return;
              // Pré-carrega o áudio do próximo bloco para transição sem pausa
              if (this.currentBlockIndex + 1 < this.blocks.length) {
                this.preRecordedProvider.preloadBlock(
                  this.pageId,
                  this.currentBlockIndex + 1
                );
              }
            },
            onEnd: () => {
              if (myRunId !== this._runId || !this.isPlaying) return;
              this._advanceToNextBlock();
            },
            onError: () => {
              if (myRunId !== this._runId || !this.isPlaying) return;
              // Marca áudio gravado indisponível na sessão para evitar loop e cai para a voz do navegador
              this._triggerOriginalAudioFallback(myRunId);
            },
          });
          return;
        }
      }

      // Caso 2: Web Speech API (vozes online ou locais do navegador)
      const chunkText = block.chunks[this.currentChunkIndex];
      const localFallback = this.browserProvider.getDefaultLocalFallbackVoice();
      const usingOriginalFallback =
        this.selectedVoiceURI === ORIGINAL_VOICE_URI && this.originalAudioUnavailable;
      let voiceToUse = null;
      let isOnlineAttempt = false;
      let usedFallback = Boolean(forceBrowserFallback || usingOriginalFallback);

      if (forceBrowserFallback || usingOriginalFallback) {
        voiceToUse =
          (this.savedBrowserVoiceURI && !this.onlineVoiceUnavailable
            ? this.browserProvider.findVoiceByURI(this.savedBrowserVoiceURI)
            : null) || localFallback;
        if (voiceToUse && voiceToUse.localService === false && !navigator.onLine) {
          voiceToUse = localFallback;
        }
        isOnlineAttempt = Boolean(voiceToUse && voiceToUse.localService === false);
      } else {
        const preferred =
          this.browserProvider.findVoiceByURI(this.selectedVoiceURI) ||
          this.browserProvider.findVoiceByURI(this.savedBrowserVoiceURI) ||
          localFallback ||
          this.browserProvider.getVoices()[0] ||
          null;

        if (preferred && preferred.localService === false && (!navigator.onLine || this.onlineVoiceUnavailable)) {
          if (localFallback) {
            voiceToUse = localFallback;
            usedFallback = true;
            this.onlineVoiceUnavailable = true;
            this.bannerLevel = "warning";
            this.bannerMessage = `Sem conexão com a voz online — usando voz local (${localFallback.name})`;
            this.retryButtonLabel = "Tentar voz online";
            this.showRetryButton = true;
          } else {
            voiceToUse = preferred;
            isOnlineAttempt = true;
          }
        } else {
          voiceToUse = preferred;
          isOnlineAttempt = Boolean(preferred && preferred.localService === false);
        }
      }

      if (!usedFallback) {
        this.bannerLevel = "none";
        this.bannerMessage = "";
        this.showRetryButton = false;
      }

      this._emit();

      this.browserProvider.speakBlock(chunkText, {
        voice: voiceToUse,
        rate: this.rate,
        signal,
        isOnlineVoice: isOnlineAttempt,
        watchdogMs: ONLINE_WATCHDOG_MS,
        onStart: () => {
          if (myRunId !== this._runId) return;
          if (isOnlineAttempt && this.onlineVoiceUnavailable) {
            this.onlineVoiceUnavailable = false;
            this.bannerLevel = "none";
            this.bannerMessage = "";
            this.showRetryButton = false;
            this._emit();
          }
        },
        onEnd: () => {
          if (myRunId !== this._runId || !this.isPlaying) return;
          this._advanceAfterChunk();
        },
        onError: (errInfo) => {
          if (myRunId !== this._runId || !this.isPlaying) return;
          const errCode = (errInfo && errInfo.error) || "synthesis-failed";

          if (
            isOnlineAttempt &&
            (errInfo.reason === "watchdog-timeout" ||
              RECOVERABLE_SPEECH_ERRORS.has(errCode))
          ) {
            this._triggerLocalFallback(myRunId, null, true);
            return;
          }

          this.isPlaying = false;
          this.bannerLevel = "error";
          this.bannerMessage = "Erro ao sintetizar voz (" + errCode + ").";
          this.showRetryButton = false;
          this._emit();
        },
      });
    }

    _advanceToNextBlock() {
      if (this.currentBlockIndex + 1 < this.blocks.length) {
        this.currentBlockIndex += 1;
        this.currentChunkIndex = 0;
        this._speakCurrentSubchunk(true);
        return;
      }
      this.isPlaying = false;
      this.currentChunkIndex = 0;
      this._clearBlockHighlight();
      this._emit();
    }

    _advanceAfterChunk() {
      const block = this.blocks[this.currentBlockIndex];
      if (!block) {
        this.isPlaying = false;
        this._clearBlockHighlight();
        this._emit();
        return;
      }

      if (this.currentChunkIndex + 1 < block.chunks.length) {
        this.currentChunkIndex += 1;
        this._speakCurrentSubchunk(false);
        return;
      }

      this._advanceToNextBlock();
    }
  }

  /* =========================================================================
   * 5. Componente de UI (Botão no Cabeçalho + Barra Única Compacta)
   * ========================================================================= */
  class TTSPlayerUI {
    constructor(controller) {
      this.ctrl = controller;
      this.els = {};
      this._injectHeaderTrigger();
      this._injectDock();
      this._bindBlockDoubleClicks();
      this.ctrl.onChange(() => this.render());
      this.render();
    }

    _injectHeaderTrigger() {
      const header = document.querySelector(".wiki-header");
      if (!header) return;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "tts-header-trigger";
      btn.className = "tts-header-trigger";
      btn.setAttribute("aria-label", "Abrir ou ocultar ledor de texto");
      btn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>' +
        '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>' +
        '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>' +
        "</svg>" +
        '<span class="tts-trigger-label">Ouvir</span>';

      btn.addEventListener("click", () => this.ctrl.toggleDock());

      const themeSwitcher = header.querySelector(".theme-switcher");
      if (themeSwitcher) {
        header.insertBefore(btn, themeSwitcher);
      } else {
        header.appendChild(btn);
      }

      this.els.headerTrigger = btn;
    }

    _injectDock() {
      const dock = document.createElement("div");
      dock.id = "tts-dock";
      dock.className = "tts-dock";
      dock.setAttribute("role", "region");
      dock.setAttribute("aria-label", "Ledor de textos");

      const rateOptionsHtml = SUPPORTED_RATES.map(
        (r) => `<option value="${r}">${Number.isInteger(r) ? r.toFixed(1) : r}x</option>`
      ).join("");

      dock.innerHTML = `
        <div class="tts-dock-card">
          <div class="tts-fallback-banner" id="tts-fallback-banner" hidden aria-live="polite">
            <span id="tts-fallback-banner-text"></span>
            <button type="button" id="tts-banner-retry-btn" class="tts-retry-btn">Tentar voz online</button>
          </div>

          <div class="tts-bar">
            <div class="tts-controls-group">
              <button type="button" id="tts-btn-prev" class="tts-btn" title="Trecho anterior" aria-label="Trecho anterior">|&lt;</button>
              <button type="button" id="tts-btn-play" class="tts-btn tts-btn-primary" title="Iniciar ou pausar leitura" aria-label="Iniciar leitura">&#9654; Ouvir</button>
              <button type="button" id="tts-btn-next" class="tts-btn" title="Próximo trecho" aria-label="Próximo trecho">&gt;|</button>
            </div>

            <div class="tts-counter" id="tts-counter" aria-live="polite">Pausado no trecho 1 de 1</div>

            <div class="tts-right-group">
              <select id="tts-voice-select" class="tts-voice-select" aria-label="Selecionar voz" title="Selecionar voz"></select>
              <select id="tts-rate-select" class="tts-rate-select" aria-label="Velocidade da leitura" title="Velocidade da leitura">
                ${rateOptionsHtml}
              </select>
              <button type="button" id="tts-btn-close" class="tts-btn tts-btn-close" title="Fechar ledor" aria-label="Fechar ledor">&times;</button>
            </div>
          </div>
        </div>
      `;

      document.body.appendChild(dock);

      this.els.dock = dock;
      this.els.fallbackBanner = dock.querySelector("#tts-fallback-banner");
      this.els.fallbackBannerText = dock.querySelector("#tts-fallback-banner-text");
      this.els.bannerRetryBtn = dock.querySelector("#tts-banner-retry-btn");
      this.els.btnPrev = dock.querySelector("#tts-btn-prev");
      this.els.btnPlay = dock.querySelector("#tts-btn-play");
      this.els.btnNext = dock.querySelector("#tts-btn-next");
      this.els.counter = dock.querySelector("#tts-counter");
      this.els.voiceSelect = dock.querySelector("#tts-voice-select");
      this.els.rateSelect = dock.querySelector("#tts-rate-select");
      this.els.btnClose = dock.querySelector("#tts-btn-close");

      this._bindDockEvents();
    }

    _bindDockEvents() {
      this.els.btnPrev.addEventListener("click", () => this.ctrl.prevBlock());
      this.els.btnPlay.addEventListener("click", () => this.ctrl.togglePlayPause());
      this.els.btnNext.addEventListener("click", () => this.ctrl.nextBlock());
      this.els.btnClose.addEventListener("click", () => this.ctrl.closeDock());

      this.els.rateSelect.addEventListener("change", (ev) => {
        this.ctrl.setRate(ev.target.value);
      });

      this.els.voiceSelect.addEventListener("change", (ev) => {
        this.ctrl.setVoice(ev.target.value);
      });

      this.els.bannerRetryBtn.addEventListener("click", () => this.ctrl.retryOnlineVoice());
    }

    _bindBlockDoubleClicks() {
      this.ctrl.blocks.forEach((block, index) => {
        block.element.classList.add("tts-readable-block");
        if (!block.element.getAttribute("title")) {
          block.element.setAttribute("title", "Duplo clique para ouvir a partir deste trecho");
        }
        block.element.addEventListener("dblclick", (ev) => {
          if (ev.target && ev.target.closest("button, input, textarea, select")) {
            return;
          }
          if (window.getSelection) {
            const sel = window.getSelection();
            if (sel && sel.removeAllRanges) sel.removeAllRanges();
          }
          this.ctrl.jumpToBlock(index, true);
        });
      });
    }

    _populateVoices() {
      const originalVoices = this.ctrl.preRecordedProvider.getVoices(this.ctrl.pageId);
      const onlineVoices = this.ctrl.browserProvider.getOnlineVoices();
      const localVoices = this.ctrl.browserProvider.getLocalVoices();

      const voiceSig =
        originalVoices.map((v) => v.uri + ":" + v.name).join(",") +
        "||" +
        onlineVoices.map((v) => v.voiceURI).join(",") +
        "||" +
        localVoices.map((v) => v.voiceURI).join(",");

      const voiceSel = this.els.voiceSelect;
      if (voiceSel.dataset.sig !== voiceSig) {
        voiceSel.textContent = "";

        // Só exibe "Voz original" quando houver áudio pré-gravado para esta página!
        if (originalVoices.length > 0) {
          const groupOrig = document.createElement("optgroup");
          groupOrig.label = "Áudio gravado do curso";
          for (const v of originalVoices) {
            const opt = document.createElement("option");
            opt.value = v.uri;
            opt.textContent = v.name;
            groupOrig.appendChild(opt);
          }
          voiceSel.appendChild(groupOrig);
        }

        if (onlineVoices.length > 0) {
          const groupOnline = document.createElement("optgroup");
          groupOnline.label = "Vozes online (requer internet)";
          for (const v of onlineVoices) {
            const opt = document.createElement("option");
            opt.value = v.voiceURI;
            opt.textContent = `${v.name} (${v.lang})`;
            groupOnline.appendChild(opt);
          }
          voiceSel.appendChild(groupOnline);
        }

        if (localVoices.length > 0) {
          const groupLocal = document.createElement("optgroup");
          groupLocal.label = "Vozes locais (offline)";
          for (const v of localVoices) {
            const opt = document.createElement("option");
            opt.value = v.voiceURI;
            opt.textContent = `${v.name} (${v.lang})`;
            groupLocal.appendChild(opt);
          }
          voiceSel.appendChild(groupLocal);
        }

        if (voiceSel.options.length === 0) {
          const emptyOpt = document.createElement("option");
          emptyOpt.value = "";
          emptyOpt.textContent = "Carregando vozes...";
          voiceSel.appendChild(emptyOpt);
        }

        voiceSel.dataset.sig = voiceSig;
      }

      if (this.ctrl.selectedVoiceURI) {
        voiceSel.value = this.ctrl.selectedVoiceURI;
      }
      const selectedOpt = voiceSel.options[voiceSel.selectedIndex];
      voiceSel.title = selectedOpt ? selectedOpt.textContent : "Selecionar voz";
    }

    render() {
      const total = this.ctrl.blocks.length;
      const current = total > 0 ? this.ctrl.currentBlockIndex + 1 : 0;

      this.els.dock.hidden = !this.ctrl.isDockOpen;
      document.body.classList.toggle("tts-dock-open", this.ctrl.isDockOpen);

      if (this.els.headerTrigger) {
        this.els.headerTrigger.classList.toggle("is-open", this.ctrl.isDockOpen);
        this.els.headerTrigger.setAttribute(
          "aria-expanded",
          this.ctrl.isDockOpen ? "true" : "false"
        );
      }

      this.els.btnPrev.disabled = total === 0 || this.ctrl.currentBlockIndex <= 0;
      this.els.btnNext.disabled =
        total === 0 || this.ctrl.currentBlockIndex >= total - 1;
      this.els.btnPlay.disabled = total === 0;

      if (this.ctrl.isPlaying) {
        this.els.btnPlay.innerHTML = "&#10074;&#10074; Pausar";
        this.els.btnPlay.setAttribute("aria-label", "Pausar leitura");
      } else {
        this.els.btnPlay.innerHTML = "&#9654; Ouvir";
        this.els.btnPlay.setAttribute("aria-label", "Iniciar leitura");
      }

      this.els.counter.classList.toggle("is-playing", this.ctrl.isPlaying);
      if (total === 0) {
        this.els.counter.textContent = "Nenhum trecho legível nesta página";
      } else if (this.ctrl.isPlaying) {
        this.els.counter.textContent = `Lendo trecho ${current} de ${total}`;
      } else {
        this.els.counter.textContent = `Pausado no trecho ${current} de ${total}`;
      }

      this.els.rateSelect.value = String(this.ctrl.rate);
      this._populateVoices();

      const showBanner = this.ctrl.bannerLevel !== "none" && Boolean(this.ctrl.bannerMessage);
      this.els.fallbackBanner.hidden = !showBanner;
      this.els.fallbackBanner.classList.toggle("is-error", this.ctrl.bannerLevel === "error");
      if (showBanner) {
        this.els.fallbackBannerText.textContent = this.ctrl.bannerMessage;
        this.els.bannerRetryBtn.textContent = this.ctrl.retryButtonLabel || "Tentar novamente";
        this.els.bannerRetryBtn.hidden = !this.ctrl.showRetryButton;
      }
    }
  }

  /* =========================================================================
   * 6. Inicialização
   * ========================================================================= */
  function initTTS() {
    if (window.__WIKI_TTS_INITIALIZED__) return;
    window.__WIKI_TTS_INITIALIZED__ = true;

    const preRecordedProvider = new PreRecordedAudioProvider();
    const browserProvider = new BrowserSpeechProvider();
    const controller = new TTSController(preRecordedProvider, browserProvider);
    const ui = new TTSPlayerUI(controller);

    window.WIKI_TTS = {
      controller,
      ui,
      providers: [preRecordedProvider, browserProvider],
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initTTS);
  } else {
    initTTS();
  }
})();
