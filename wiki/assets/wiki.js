/* ALS Criar Curso: Runtime da Wiki HTML Pessoal (100% offline, zero fetch) */
(function () {
  "use strict";

  const SCHEMA_VERSION = 1;
  const VALID_THEMES = new Set(["claro", "escuro", "sepia"]);
  const manifest = window.WIKI_MANIFEST || {};
  const glossary = window.WIKI_GLOSSARY || {};
  const searchIndex = Array.isArray(window.WIKI_SEARCH_INDEX)
    ? window.WIKI_SEARCH_INDEX
    : [];

  const courseSlug =
    manifest.course_slug ||
    document.documentElement.getAttribute("data-course-slug") ||
    "curso";
  const rootPrefix =
    document.documentElement.getAttribute("data-root-prefix") || "";
  const storageKey = "als_curso_v1:" + courseSlug;

  function defaultState() {
    return {
      schema_version: SCHEMA_VERSION,
      course_slug: courseSlug,
      theme: "claro",
      readLessons: {},
      checkboxes: {},
      quizzes: {},
      notes: {},
    };
  }

  function isPlainObject(val) {
    return val !== null && typeof val === "object" && !Array.isArray(val);
  }

  function sanitizeBoolMap(obj) {
    const out = {};
    if (!isPlainObject(obj)) return out;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "boolean" && v) out[k] = true;
    }
    return out;
  }

  function sanitizeNotesMap(obj) {
    const out = {};
    if (!isPlainObject(obj)) return out;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }

  function sanitizeQuizzesMap(obj) {
    const out = {};
    if (!isPlainObject(obj)) return out;
    for (const [qid, entry] of Object.entries(obj)) {
      if (!isPlainObject(entry)) continue;
      const cleanAnswers = {};
      if (isPlainObject(entry.answers)) {
        for (const [qNum, ans] of Object.entries(entry.answers)) {
          if (typeof ans === "string") cleanAnswers[qNum] = ans;
        }
      }
      out[qid] = {
        score: Number.isFinite(Number(entry.score)) ? Number(entry.score) : 0,
        total: Number.isFinite(Number(entry.total)) ? Number(entry.total) : 0,
        pct: Number.isFinite(Number(entry.pct)) ? Number(entry.pct) : 0,
        answers: cleanAnswers,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
      };
    }
    return out;
  }

  function loadState() {
    const base = defaultState();
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) return base;
      if (VALID_THEMES.has(parsed.theme)) base.theme = parsed.theme;
      base.readLessons = sanitizeBoolMap(parsed.readLessons);
      base.checkboxes = sanitizeBoolMap(parsed.checkboxes);
      base.quizzes = sanitizeQuizzesMap(parsed.quizzes);
      base.notes = sanitizeNotesMap(parsed.notes);
      return base;
    } catch (_err) {
      return base;
    }
  }

  let state = loadState();

  function saveState() {
    state.schema_version = SCHEMA_VERSION;
    state.course_slug = courseSlug;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (_err) {
      // Ignora erro de cota caso o navegador bloqueie localStorage em modo privado
    }
  }

  function normalizeText(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function buildRelativeHref(targetUrl) {
    const safePrefix = rootPrefix === "/" ? "" : rootPrefix;
    return safePrefix + targetUrl;
  }

  /* =========================
   * 1. Temas (Claro / Escuro / Sépia)
   * ========================= */
  function applyTheme(theme) {
    const safeTheme = VALID_THEMES.has(theme) ? theme : "claro";
    document.documentElement.setAttribute("data-theme", safeTheme);
    state.theme = safeTheme;
    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      const active = btn.getAttribute("data-theme-choice") === safeTheme;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function initThemeSwitcher() {
    applyTheme(state.theme);
    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosen = btn.getAttribute("data-theme-choice");
        applyTheme(chosen);
        saveState();
      });
    });
  }

  /* =========================
   * 2. Sidebar (Desktop + Mobile) e Indicadores de Leitura
   * ========================= */
  function initSidebar() {
    const toggle = document.getElementById("sidebar-toggle");
    const sidebar = document.getElementById("wiki-sidebar");
    if (!toggle) return;

    toggle.addEventListener("click", () => {
      if (window.innerWidth <= 900) {
        const open = document.body.classList.toggle("sidebar-mobile-open");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
      } else {
        const collapsed = document.body.classList.toggle("sidebar-collapsed");
        toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
      }
    });

    if (sidebar) {
      document.addEventListener("click", (ev) => {
        if (
          window.innerWidth <= 900 &&
          document.body.classList.contains("sidebar-mobile-open") &&
          !sidebar.contains(ev.target) &&
          ev.target !== toggle
        ) {
          document.body.classList.remove("sidebar-mobile-open");
          toggle.setAttribute("aria-expanded", "false");
        }
      });
    }
  }

  function syncSidebarReadDots() {
    document.querySelectorAll("[data-lesson-id]").forEach((li) => {
      const lid = li.getAttribute("data-lesson-id");
      li.classList.toggle("is-read", Boolean(state.readLessons[lid]));
    });
  }

  function initLessonReadCheckbox() {
    const cb = document.getElementById("lesson-read-checkbox");
    if (!cb) return;
    const lessonId = cb.getAttribute("data-lesson-read");
    if (!lessonId) return;

    cb.checked = Boolean(state.readLessons[lessonId]);
    cb.addEventListener("change", () => {
      if (cb.checked) {
        state.readLessons[lessonId] = true;
      } else {
        delete state.readLessons[lessonId];
      }
      saveState();
      syncSidebarReadDots();
    });
  }

  /* =========================
   * 3. Checklists com ID Estável
   * ========================= */
  function initChecklists() {
    document.querySelectorAll(".wiki-checkbox[data-checkbox-id]").forEach((cb) => {
      const cbId = cb.getAttribute("data-checkbox-id");
      if (!cbId) return;
      if (Object.prototype.hasOwnProperty.call(state.checkboxes, cbId)) {
        cb.checked = Boolean(state.checkboxes[cbId]);
      }
      cb.addEventListener("change", () => {
        if (cb.checked) {
          state.checkboxes[cbId] = true;
        } else {
          delete state.checkboxes[cbId];
        }
        saveState();
      });
    });
  }

  /* =========================
   * 4. Busca Offline Instantânea
   * ========================= */
  function initSearch() {
    const input = document.getElementById("wiki-search-input");
    const resultsBox = document.getElementById("wiki-search-results");
    if (!input || !resultsBox) return;

    const prepared = searchIndex.map((item) => ({
      item,
      normTitle: normalizeText(item.title),
      normSub: normalizeText(item.subtitle),
      normText: normalizeText(item.text),
    }));

    const typeLabels = {
      inicio: "Início",
      modulo: "Módulo",
      aula: "Aula",
      glossario: "Glossário",
    };

    let focusedIdx = -1;

    function closeResults() {
      resultsBox.hidden = true;
      resultsBox.textContent = "";
      focusedIdx = -1;
    }

    function buildSnippet(rawText, queryNorm) {
      if (!rawText) return "";
      const norm = normalizeText(rawText);
      const pos = norm.indexOf(queryNorm);
      if (pos === -1) return rawText.slice(0, 110) + (rawText.length > 110 ? "..." : "");
      const start = Math.max(0, pos - 40);
      const end = Math.min(rawText.length, pos + queryNorm.length + 70);
      return (start > 0 ? "..." : "") + rawText.slice(start, end) + (end < rawText.length ? "..." : "");
    }

    function renderResults(query) {
      const qNorm = normalizeText(query).trim();
      if (qNorm.length < 2) {
        closeResults();
        return;
      }

      const scored = [];
      for (const entry of prepared) {
        let score = 0;
        if (entry.normTitle.includes(qNorm)) score += 100;
        if (entry.normSub.includes(qNorm)) score += 40;
        if (entry.normText.includes(qNorm)) score += 15;
        if (score > 0) scored.push({ score, item: entry.item });
      }
      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, 10);

      resultsBox.textContent = "";
      focusedIdx = -1;

      if (top.length === 0) {
        const empty = document.createElement("div");
        empty.className = "search-empty";
        empty.textContent = "Nenhum resultado encontrado na wiki.";
        resultsBox.appendChild(empty);
        resultsBox.hidden = false;
        return;
      }

      for (const hit of top) {
        const link = document.createElement("a");
        link.className = "search-result-item";
        link.href = buildRelativeHref(hit.item.url);

        const head = document.createElement("div");
        head.className = "search-result-head";

        const badge = document.createElement("span");
        badge.className = "search-badge";
        badge.textContent = typeLabels[hit.item.type] || hit.item.type;

        const titleSpan = document.createElement("span");
        titleSpan.textContent = hit.item.title;

        head.appendChild(badge);
        head.appendChild(titleSpan);
        link.appendChild(head);

        const snippet = document.createElement("div");
        snippet.className = "search-snippet";
        snippet.textContent = buildSnippet(hit.item.text, qNorm);
        link.appendChild(snippet);

        resultsBox.appendChild(link);
      }

      resultsBox.hidden = false;
    }

    input.addEventListener("input", () => renderResults(input.value));
    input.addEventListener("focus", () => {
      if (input.value.trim().length >= 2) renderResults(input.value);
    });

    input.addEventListener("keydown", (ev) => {
      const items = resultsBox.querySelectorAll(".search-result-item");
      if (ev.key === "Escape") {
        closeResults();
        input.blur();
        return;
      }
      if (!items.length || resultsBox.hidden) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        focusedIdx = (focusedIdx + 1) % items.length;
        items.forEach((el, idx) => el.classList.toggle("is-focused", idx === focusedIdx));
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        focusedIdx = (focusedIdx - 1 + items.length) % items.length;
        items.forEach((el, idx) => el.classList.toggle("is-focused", idx === focusedIdx));
      } else if (ev.key === "Enter" && focusedIdx >= 0) {
        ev.preventDefault();
        items[focusedIdx].click();
      }
    });

    document.addEventListener("click", (ev) => {
      if (!resultsBox.contains(ev.target) && ev.target !== input) {
        closeResults();
      }
    });
  }

  /* =========================
   * 5. Tooltips do Glossário (Hover e Teclado)
   * ========================= */
  function initGlossaryTooltips() {
    const tooltip = document.getElementById("glossary-tooltip");
    if (!tooltip) return;

    let hideTimer = null;

    function cancelHide() {
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    }

    function scheduleHide() {
      cancelHide();
      hideTimer = window.setTimeout(() => {
        tooltip.hidden = true;
      }, 160);
    }

    function showTooltipFor(anchor) {
      const slug = anchor.getAttribute("data-term-slug");
      const entry = glossary[slug];
      if (!entry) return;

      cancelHide();
      tooltip.textContent = "";

      const titleEl = document.createElement("div");
      titleEl.className = "glossary-tooltip-title";
      titleEl.textContent = entry.term;
      tooltip.appendChild(titleEl);

      const defEl = document.createElement("p");
      defEl.className = "glossary-tooltip-def";
      defEl.textContent = entry.shortDef || "";
      tooltip.appendChild(defEl);

      const linkEl = document.createElement("a");
      linkEl.className = "glossary-tooltip-link";
      linkEl.href = anchor.getAttribute("href") || buildRelativeHref(entry.url);
      linkEl.textContent = "Ver termo completo";
      tooltip.appendChild(linkEl);

      tooltip.hidden = false;

      const rect = anchor.getBoundingClientRect();
      const ttRect = tooltip.getBoundingClientRect();
      const margin = 10;
      let left = rect.left;
      if (left + ttRect.width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - ttRect.width - margin);
      }
      let top = rect.bottom + 8;
      if (top + ttRect.height > window.innerHeight - margin) {
        top = Math.max(margin, rect.top - ttRect.height - 8);
      }
      tooltip.style.left = Math.round(left) + "px";
      tooltip.style.top = Math.round(top) + "px";
    }

    document.querySelectorAll(".glossary-term[data-term-slug]").forEach((el) => {
      el.addEventListener("mouseenter", () => showTooltipFor(el));
      el.addEventListener("mouseleave", scheduleHide);
      el.addEventListener("focus", () => showTooltipFor(el));
      el.addEventListener("blur", scheduleHide);
    });

    tooltip.addEventListener("mouseenter", cancelHide);
    tooltip.addEventListener("mouseleave", scheduleHide);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") tooltip.hidden = true;
    });
  }

  /* =========================
   * 6. Questionários Interativos (Corrigir / Refazer / Progresso)
   * ========================= */
  function initQuizzes() {
    document.querySelectorAll(".quiz-container[data-quiz-id]").forEach((container) => {
      const quizId = container.getAttribute("data-quiz-id");
      const payloadEl = container.querySelector(".quiz-payload");
      const checkBtn = container.querySelector(".btn-quiz-check");
      const resetBtn = container.querySelector(".btn-quiz-reset");
      const scoreEl = container.querySelector(".quiz-score");
      if (!quizId || !payloadEl || !checkBtn || !resetBtn || !scoreEl) return;

      let payload;
      try {
        payload = JSON.parse(payloadEl.textContent || "{}");
      } catch (_err) {
        return;
      }

      const questions = Array.isArray(payload.questions) ? payload.questions : [];
      const qByNum = new Map(questions.map((q) => [String(q.num), q]));

      function evaluate(persist) {
        let correctCount = 0;
        const answers = {};

        container.querySelectorAll(".quiz-question[data-question-num]").forEach((fs) => {
          const num = fs.getAttribute("data-question-num");
          const qData = qByNum.get(String(num));
          if (!qData) return;

          const selected = fs.querySelector('input[type="radio"]:checked');
          const chosen = selected ? selected.value.toLowerCase() : "";
          answers[num] = chosen;
          const isRight = chosen === qData.answer;
          if (isRight) correctCount += 1;

          fs.querySelectorAll(".quiz-option").forEach((opt) => {
            const letter = opt.getAttribute("data-option");
            opt.classList.remove("is-correct", "is-wrong");
            if (letter === qData.answer) {
              opt.classList.add("is-correct");
            } else if (chosen && letter === chosen) {
              opt.classList.add("is-wrong");
            }
          });

          const fb = fs.querySelector(".quiz-feedback");
          if (fb) {
            fb.hidden = false;
            fb.classList.remove("is-correct", "is-wrong");
            fb.classList.add(isRight ? "is-correct" : "is-wrong");
            fb.textContent = "";

            const statusStrong = document.createElement("strong");
            statusStrong.textContent = isRight
              ? "Correto (" + qData.answer + "): "
              : chosen
                ? "Incorreto (sua resposta: " + chosen + "; correta: " + qData.answer + "): "
                : "Não respondida (correta: " + qData.answer + "): ";
            fb.appendChild(statusStrong);

            const expSpan = document.createElement("span");
            // explanationHtml já foi escapado e renderizado com segurança por build_wiki.py
            expSpan.innerHTML = qData.explanationHtml || "";
            fb.appendChild(expSpan);
          }
        });

        const total = questions.length;
        const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;
        scoreEl.textContent =
          "Resultado: " + correctCount + "/" + total + " (" + pct + "%)";

        if (persist) {
          state.quizzes[quizId] = {
            score: correctCount,
            total,
            pct,
            answers,
            updatedAt: new Date().toISOString(),
          };
          saveState();
        }
      }

      function restoreSaved() {
        const saved = state.quizzes[quizId];
        if (!isPlainObject(saved) || !isPlainObject(saved.answers)) return;
        container.querySelectorAll(".quiz-question[data-question-num]").forEach((fs) => {
          const num = fs.getAttribute("data-question-num");
          const chosen = saved.answers[num];
          if (typeof chosen !== "string" || !chosen) return;
          const radio = Array.from(fs.querySelectorAll('input[type="radio"]')).find(
            (r) => r.value === chosen
          );
          if (radio) radio.checked = true;
        });
        evaluate(false);
      }

      checkBtn.addEventListener("click", () => evaluate(true));

      resetBtn.addEventListener("click", () => {
        container.querySelectorAll('input[type="radio"]').forEach((r) => {
          r.checked = false;
        });
        container.querySelectorAll(".quiz-option").forEach((opt) => {
          opt.classList.remove("is-correct", "is-wrong");
        });
        container.querySelectorAll(".quiz-feedback").forEach((fb) => {
          fb.hidden = true;
          fb.textContent = "";
          fb.classList.remove("is-correct", "is-wrong");
        });
        scoreEl.textContent = "";
        delete state.quizzes[quizId];
        saveState();
      });

      restoreSaved();
    });
  }

  /* =========================
   * 7. Anotações Pessoais por Aula (Debounce 300ms)
   * ========================= */
  function initPersonalNotes() {
    const textarea = document.getElementById("personal-notes-input");
    const statusEl = document.getElementById("personal-notes-status");
    const detailsEl = document.getElementById("personal-notes");
    if (!textarea || !statusEl) return;

    const pageId = textarea.getAttribute("data-notes-page");
    if (!pageId) return;

    const existing = typeof state.notes[pageId] === "string" ? state.notes[pageId] : "";
    textarea.value = existing;

    function updateSummaryBadge(text) {
      if (!detailsEl) return;
      const summary = detailsEl.querySelector("summary");
      if (!summary) return;
      summary.textContent = text.trim()
        ? "Anotações pessoais desta aula (salvas)"
        : "Anotações pessoais desta aula";
    }

    function updateStatus(prefix) {
      const len = textarea.value.length;
      statusEl.textContent = prefix + " (" + len + " caractere" + (len === 1 ? "" : "s") + ")";
    }

    updateSummaryBadge(existing);
    updateStatus(existing.trim() ? "Anotação carregada" : "Salvo localmente no navegador");

    let debounceTimer = null;
    textarea.addEventListener("input", () => {
      updateStatus("Salvando...");
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        const val = textarea.value;
        if (val.trim()) {
          state.notes[pageId] = val;
        } else {
          delete state.notes[pageId];
        }
        saveState();
        updateSummaryBadge(val);
        const now = new Date().toLocaleTimeString("pt-BR");
        updateStatus("Salvo localmente às " + now);
      }, 300);
    });
  }

  /* =========================
   * 8. Painel de Progresso e Backup JSON (Export / Import Validado)
   * ========================= */
  function renderProgressDashboard() {
    const dashboard = document.getElementById("progress-dashboard");
    const summaryEl = document.getElementById("progress-summary");
    const nextEl = document.getElementById("progress-next-lessons");
    const modulesEl = document.getElementById("progress-modules");
    if (!dashboard || !summaryEl || !nextEl || !modulesEl) return;

    const modulos = Array.isArray(manifest.modulos) ? manifest.modulos : [];
    const allLessons = [];
    for (const mod of modulos) {
      for (const ls of mod.aulas || []) {
        allLessons.push({ mod, ls });
      }
    }

    const totalLessons = allLessons.length;
    const readCount = allLessons.filter(({ ls }) => Boolean(state.readLessons[ls.slug])).length;
    const pct = totalLessons > 0 ? Math.round((readCount / totalLessons) * 100) : 0;

    const quizEntries = Object.values(state.quizzes || {}).filter(isPlainObject);
    const quizCount = quizEntries.length;
    const quizAvg =
      quizCount > 0
        ? Math.round(
            quizEntries.reduce((acc, q) => acc + (Number(q.pct) || 0), 0) / quizCount
          )
        : null;
    const notesCount = Object.keys(state.notes || {}).filter(
      (k) => typeof state.notes[k] === "string" && state.notes[k].trim()
    ).length;

    summaryEl.textContent = "";
    const lead = document.createElement("div");
    lead.textContent =
      readCount + " de " + totalLessons + " aulas lidas (" + pct + "%)";
    lead.style.fontWeight = "700";
    summaryEl.appendChild(lead);

    const track = document.createElement("div");
    track.className = "progress-bar-track";
    const fill = document.createElement("div");
    fill.className = "progress-bar-fill";
    fill.style.width = pct + "%";
    track.appendChild(fill);
    summaryEl.appendChild(track);

    const stats = document.createElement("div");
    stats.className = "progress-stats";

    const s1 = document.createElement("span");
    s1.textContent =
      quizCount > 0
        ? "Questionários respondidos: " + quizCount + " (média " + quizAvg + "%)"
        : "Questionários respondidos: 0";
    stats.appendChild(s1);

    const s2 = document.createElement("span");
    s2.textContent = "Aulas com anotações: " + notesCount;
    stats.appendChild(s2);

    summaryEl.appendChild(stats);

    // Próximas aulas a ler
    nextEl.textContent = "";
    const unread = allLessons.filter(({ ls }) => !state.readLessons[ls.slug]).slice(0, 5);
    if (unread.length > 0) {
      const h3 = document.createElement("strong");
      h3.textContent = "Próximas aulas para continuar:";
      nextEl.appendChild(h3);

      const ul = document.createElement("ul");
      for (const { mod, ls } of unread) {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = buildRelativeHref(ls.url);
        a.textContent = ls.titulo + " (" + mod.titulo + ")";
        li.appendChild(a);
        ul.appendChild(li);
      }
      nextEl.appendChild(ul);
    } else if (totalLessons > 0) {
      const doneMsg = document.createElement("p");
      doneMsg.textContent = "Todas as aulas deste curso foram marcadas como lidas.";
      nextEl.appendChild(doneMsg);
    }

    // Progresso por módulo
    modulesEl.textContent = "";
    for (const mod of modulos) {
      const aulas = mod.aulas || [];
      const done = aulas.filter((a) => Boolean(state.readLessons[a.slug])).length;
      const mPct = aulas.length > 0 ? Math.round((done / aulas.length) * 100) : 0;

      const card = document.createElement("div");
      card.className = "progress-module-card";

      const titleLink = document.createElement("a");
      titleLink.href = buildRelativeHref(mod.url);
      titleLink.textContent = mod.titulo;
      titleLink.style.fontWeight = "700";
      card.appendChild(titleLink);

      const meta = document.createElement("div");
      meta.className = "progress-module-meta";
      const parteText = mod.parte ? mod.parte + " • " : "";
      meta.textContent = parteText + done + "/" + aulas.length + " aulas (" + mPct + "%)";
      card.appendChild(meta);

      const mTrack = document.createElement("div");
      mTrack.className = "progress-bar-track";
      const mFill = document.createElement("div");
      mFill.className = "progress-bar-fill";
      mFill.style.width = mPct + "%";
      mTrack.appendChild(mFill);
      card.appendChild(mTrack);

      modulesEl.appendChild(card);
    }
  }

  function showBackupFeedback(message, isError) {
    const fb = document.getElementById("backup-feedback");
    if (!fb) return;
    fb.hidden = false;
    fb.textContent = message;
    fb.classList.remove("is-success", "is-error");
    fb.classList.add(isError ? "is-error" : "is-success");
  }

  function validateBackupPayload(parsed) {
    if (!isPlainObject(parsed)) {
      return "Arquivo inválido: o conteúdo JSON não é um objeto.";
    }
    if (parsed.schema_version !== SCHEMA_VERSION) {
      return (
        "Versão de backup incompatível (esperada: " +
        SCHEMA_VERSION +
        ", recebida: " +
        String(parsed.schema_version) +
        ")."
      );
    }
    if (parsed.course_slug !== courseSlug) {
      return (
        "Backup pertence a outro curso (" +
        String(parsed.course_slug || "desconhecido") +
        "). Este curso usa slug '" +
        courseSlug +
        "'. Importação bloqueada para proteger seu progresso atual."
      );
    }
    if (
      !isPlainObject(parsed.readLessons) ||
      !isPlainObject(parsed.checkboxes) ||
      !isPlainObject(parsed.quizzes) ||
      !isPlainObject(parsed.notes)
    ) {
      return "Estrutura do backup incompleta (campos obrigatórios ausentes ou inválidos).";
    }
    for (const val of Object.values(parsed.quizzes)) {
      if (!isPlainObject(val)) {
        return "Backup inválido: entrada de questionário corrompida (esperado objeto).";
      }
      if (val.answers !== undefined && !isPlainObject(val.answers)) {
        return "Backup inválido: respostas de questionário corrompidas.";
      }
    }
    for (const val of Object.values(parsed.notes)) {
      if (typeof val !== "string") {
        return "Backup inválido: anotações pessoais devem ser texto.";
      }
    }
    return null;
  }

  function initBackupControls() {
    const exportBtn = document.getElementById("btn-export-backup");
    const importBtn = document.getElementById("btn-import-backup");
    const importInput = document.getElementById("input-import-backup");
    const resetBtn = document.getElementById("btn-reset-progress");

    if (exportBtn) {
      exportBtn.addEventListener("click", () => {
        const payload = {
          schema_version: SCHEMA_VERSION,
          course_slug: courseSlug,
          exported_at: new Date().toISOString(),
          theme: state.theme,
          readLessons: state.readLessons,
          checkboxes: state.checkboxes,
          quizzes: state.quizzes,
          notes: state.notes,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const dateTag = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = "backup-" + courseSlug + "-" + dateTag + ".json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showBackupFeedback("Backup exportado com sucesso.", false);
      });
    }

    if (importBtn && importInput) {
      importBtn.addEventListener("click", () => {
        importInput.value = "";
        importInput.click();
      });

      importInput.addEventListener("change", () => {
        const file = importInput.files && importInput.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
          let parsed;
          try {
            parsed = JSON.parse(String(reader.result || ""));
          } catch (_err) {
            showBackupFeedback(
              "Erro ao importar: arquivo JSON malformado. Seu progresso atual foi mantido.",
              true
            );
            return;
          }

          const errMsg = validateBackupPayload(parsed);
          if (errMsg) {
            showBackupFeedback(errMsg, true);
            return;
          }

          state = {
            schema_version: SCHEMA_VERSION,
            course_slug: courseSlug,
            theme: VALID_THEMES.has(parsed.theme) ? parsed.theme : state.theme,
            readLessons: sanitizeBoolMap(parsed.readLessons),
            checkboxes: sanitizeBoolMap(parsed.checkboxes),
            quizzes: sanitizeQuizzesMap(parsed.quizzes),
            notes: sanitizeNotesMap(parsed.notes),
          };
          saveState();
          applyTheme(state.theme);
          syncSidebarReadDots();
          renderProgressDashboard();
          showBackupFeedback("Backup importado e progresso restaurado com sucesso.", false);
        };
        reader.readAsText(file, "utf-8");
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        const ok = window.confirm(
          "Deseja limpar todo o progresso, notas de questionários e anotações pessoais deste curso neste navegador?"
        );
        if (!ok) return;
        const currentTheme = state.theme;
        state = defaultState();
        state.theme = currentTheme;
        saveState();
        syncSidebarReadDots();
        renderProgressDashboard();
        showBackupFeedback("Progresso deste curso limpo neste navegador.", false);
      });
    }
  }

  /* =========================
   * Inicialização
   * ========================= */
  initThemeSwitcher();
  initSidebar();
  syncSidebarReadDots();
  initLessonReadCheckbox();
  initChecklists();
  initSearch();
  initGlossaryTooltips();
  initQuizzes();
  initPersonalNotes();
  renderProgressDashboard();
  initBackupControls();
})();
