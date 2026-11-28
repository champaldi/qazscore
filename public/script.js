// Set to a form endpoint (e.g. Formspree URL or a Supabase REST function) to receive beta signups.
// While empty, signups are only saved in this browser's localStorage.
const BETA_ENDPOINT = "";
const BETA_STORAGE_KEY = "qazscore_beta";
const LANG_STORAGE_KEY = "qazscore_lang";

document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scrollToId = (id) =>
    $(id).scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });

  // 1. Scroll reveal
  const revealElements = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !reduceMotion) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -24px 0px" }
    );
    revealElements.forEach((el) => observer.observe(el));
  } else {
    revealElements.forEach((el) => el.classList.add("is-visible"));
  }

  // 2. i18n (EN / RU / KZ)
  const LANGS = ["ru", "kz"];
  const HTML_LANG = { ru: "ru", kz: "kk" };
  let currentLang = "ru";

  const t = (key) => window.I18N[currentLang][key] ?? window.I18N.ru[key] ?? key;
  const fmt = (key, vars) =>
    t(key).replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ""));

  function detectLang() {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (LANGS.includes(saved)) return saved;
    return (navigator.language || "").toLowerCase().startsWith("kk") ? "kz" : "ru";
  }

  // 3. Calculators
  let readingMode = "academic";

  const calcListening = $("calcListening");
  const calcReading = $("calcReading");
  const calcWriting = $("calcWriting");
  const calcSpeaking = $("calcSpeaking");
  const calcOverall = $("calcOverall");
  const calcCefr = $("calcCefr");
  const calcRaw = $("calcRaw");
  const rawListeningRange = $("rawListeningRange");
  const rawListeningNum = $("rawListeningNum");
  const rawReadingRange = $("rawReadingRange");
  const rawReadingNum = $("rawReadingNum");

  function getCefrLabel(band) {
    if (band >= 8.5) return t("cefrC2");
    if (band >= 7.0) return t("cefrC1");
    if (band >= 5.5) return t("cefrB2");
    return t("cefrB1");
  }

  function updateCalculator() {
    const l = parseFloat(calcListening.value);
    const r = parseFloat(calcReading.value);
    const w = parseFloat(calcWriting.value);
    const s = parseFloat(calcSpeaking.value);

    $("valListening").textContent = l.toFixed(1);
    $("valReading").textContent = r.toFixed(1);
    $("valWriting").textContent = w.toFixed(1);
    $("valSpeaking").textContent = s.toFixed(1);

    const avg = (l + r + w + s) / 4;
    const rounded = Math.round(avg * 2) / 2;

    calcOverall.textContent = rounded.toFixed(1);
    calcCefr.textContent = getCefrLabel(rounded);
    calcRaw.textContent = fmt("rawAvg", { n: avg.toFixed(2) });
  }

  const LISTENING_TABLE = [
    [39, 9.0], [37, 8.5], [35, 8.0], [32, 7.5], [30, 7.0], [26, 6.5], [23, 6.0], [18, 5.5],
    [16, 5.0], [13, 4.5], [11, 4.0], [8, 3.5], [6, 3.0], [4, 2.5], [1, 1.0], [0, 0.0],
  ];
  const READING_ACADEMIC_TABLE = [
    [39, 9.0], [37, 8.5], [35, 8.0], [33, 7.5], [30, 7.0], [27, 6.5], [23, 6.0], [19, 5.5],
    [15, 5.0], [13, 4.5], [10, 4.0], [8, 3.5], [6, 3.0], [4, 2.5], [1, 1.0], [0, 0.0],
  ];
  const READING_GENERAL_TABLE = [
    [40, 9.0], [39, 8.5], [37, 8.0], [36, 7.5], [34, 7.0], [32, 6.5], [30, 6.0], [27, 5.5],
    [23, 5.0], [19, 4.5], [15, 4.0], [12, 3.5], [9, 3.0], [6, 2.5], [1, 1.0], [0, 0.0],
  ];

  function lookupBand(score, table) {
    for (let i = 0; i < table.length; i++) {
      if (score >= table[i][0]) {
        return { band: table[i][1], nextTier: i > 0 ? table[i - 1] : null };
      }
    }
    return { band: 0.0, nextTier: table[table.length - 2] };
  }

  function clampRaw(val) {
    const n = parseInt(val, 10);
    return Number.isNaN(n) ? 0 : Math.max(0, Math.min(40, n));
  }

  function renderConverter(score, table, ids) {
    const { band, nextTier } = lookupBand(score, table);
    $(ids.band).textContent = band.toFixed(1);
    $(ids.acc).textContent = fmt("accuracy", { p: Math.round((score / 40) * 100), s: score });
    $(ids.next).textContent = nextTier
      ? fmt("nextTier", { s: nextTier[0], b: nextTier[1].toFixed(1) })
      : t("maxBand");
  }

  function updateListeningConverter(val) {
    const score = clampRaw(val);
    rawListeningRange.value = score;
    rawListeningNum.value = score;
    renderConverter(score, LISTENING_TABLE, {
      band: "listeningBandOut", acc: "listeningAccuracyOut", next: "listeningNextTier",
    });
  }

  function updateReadingConverter(val) {
    const score = clampRaw(val);
    rawReadingRange.value = score;
    rawReadingNum.value = score;
    renderConverter(
      score,
      readingMode === "general" ? READING_GENERAL_TABLE : READING_ACADEMIC_TABLE,
      { band: "readingBandOut", acc: "readingAccuracyOut", next: "readingNextTier" }
    );
  }

  function setActiveInstrument(name) {
    const panels = { overall: $("panelOverall"), listening: $("panelListening"), reading: $("panelReading") };
    document.querySelectorAll(".instrument-card").forEach((card) => {
      const isMatch = card.dataset.instrument === name;
      card.classList.toggle("is-active", isMatch);
      card.setAttribute("aria-selected", String(isMatch));
    });
    Object.entries(panels).forEach(([key, panel]) => {
      panel.hidden = key !== name;
      if (key === name) panel.classList.add("is-visible");
    });
  }

  document.querySelectorAll(".instrument-card").forEach((card) => {
    card.addEventListener("click", () => setActiveInstrument(card.dataset.instrument));
  });

  document.querySelectorAll(".seg-btn[data-reading-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      readingMode = btn.dataset.readingMode;
      document.querySelectorAll(".seg-btn[data-reading-mode]").forEach((b) =>
        b.classList.toggle("is-active", b === btn)
      );
      updateReadingConverter(rawReadingRange.value);
    });
  });

  [calcListening, calcReading, calcWriting, calcSpeaking].forEach((i) =>
    i.addEventListener("input", updateCalculator)
  );
  [rawListeningRange, rawListeningNum].forEach((i) =>
    i.addEventListener("input", (e) => updateListeningConverter(e.target.value))
  );
  [rawReadingRange, rawReadingNum].forEach((i) =>
    i.addEventListener("input", (e) => updateReadingConverter(e.target.value))
  );

  $("sendListeningBtn").addEventListener("click", () => {
    calcListening.value = Math.max(4.0, parseFloat($("listeningBandOut").textContent)).toFixed(1);
    updateCalculator();
    setActiveInstrument("overall");
  });
  $("sendReadingBtn").addEventListener("click", () => {
    calcReading.value = Math.max(4.0, parseFloat($("readingBandOut").textContent)).toFixed(1);
    updateCalculator();
    setActiveInstrument("overall");
  });

  // 4. Beta signup
  const form = $("betaForm");
  const confirmation = $("betaConfirmation");
  const notesInput = $("notes");
  const submitBtn = $("betaSubmit");

  $("examDate").min = new Date().toISOString().split("T")[0];

  $("applyBaselineBtn").addEventListener("click", () => {
    notesInput.value = fmt("baselineNote", {
      o: calcOverall.textContent,
      l: $("valListening").textContent,
      r: $("valReading").textContent,
      w: $("valWriting").textContent,
      s: $("valSpeaking").textContent,
    });
    scrollToId("join");
  });

  function loadSignups() {
    try {
      return JSON.parse(localStorage.getItem(BETA_STORAGE_KEY) || "[]");
    } catch {
      return [];
    }
  }

  function validateForm() {
    $("nameError").textContent = "";
    $("emailError").textContent = "";
    $("sendError").textContent = "";
    let valid = true;
    if ($("fullName").value.trim().length < 2) {
      $("nameError").textContent = t("eName");
      valid = false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test($("email").value.trim())) {
      $("emailError").textContent = t("eEmail");
      valid = false;
    }
    return valid;
  }

  let lastSignup = null;

  function renderConfirmationText() {
    if (!lastSignup) return;
    $("okTitle").textContent = fmt("okTitle", { name: lastSignup.name });
    $("okCopy").textContent = fmt("okCopy", { email: lastSignup.email });
    $("okLocal").hidden = Boolean(BETA_ENDPOINT);
    $("okLocal").textContent = t("okLocal");
  }

  function showConfirmation(signup) {
    lastSignup = signup;
    renderConfirmationText();
    form.hidden = true;
    confirmation.hidden = false;
    confirmation.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!validateForm()) return;

    const signup = {
      name: $("fullName").value.trim(),
      email: $("email").value.trim(),
      exam: $("examType").value,
      band: $("targetBand").value,
      experience: $("experience").value,
      examDate: $("examDate").value,
      notes: notesInput.value.trim(),
      lang: currentLang,
      createdAt: new Date().toISOString(),
    };

    submitBtn.disabled = true;
    submitBtn.textContent = t("fSending");
    try {
      if (BETA_ENDPOINT) {
        const res = await fetch(BETA_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(signup),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } else {
        const all = loadSignups();
        all.push(signup);
        localStorage.setItem(BETA_STORAGE_KEY, JSON.stringify(all));
      }
      showConfirmation(signup);
    } catch {
      $("sendError").textContent = t("eSend");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = t("fSubmit");
    }
  });

  $("resetBetaBtn").addEventListener("click", () => {
    form.reset();
    form.hidden = false;
    confirmation.hidden = true;
  });

  // 5. Mobile nav
  const navToggle = $("navToggle");
  const navLinks = $("navLinks");
  const setNav = (open) => {
    navLinks.classList.toggle("is-open", open);
    navToggle.setAttribute("aria-expanded", String(open));
  };
  navToggle.addEventListener("click", () => setNav(navToggle.getAttribute("aria-expanded") !== "true"));
  navLinks.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setNav(false)));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && navLinks.classList.contains("is-open")) {
      setNav(false);
      navToggle.focus();
    }
  });

  // 6. FAQ / guides accordions (single-open per list)
  document.querySelectorAll(".faq-list").forEach((list) => {
    const triggers = list.querySelectorAll(".faq-trigger");
    triggers.forEach((btn) => {
      btn.addEventListener("click", () => {
        const wasOpen = btn.getAttribute("aria-expanded") === "true";
        triggers.forEach((other) => {
          other.setAttribute("aria-expanded", "false");
          other.nextElementSibling.hidden = true;
        });
        if (!wasOpen) {
          btn.setAttribute("aria-expanded", "true");
          btn.nextElementSibling.hidden = false;
        }
      });
    });
  });

  // 7. Mini check modal
  const modal = $("diagnosticModal");
  const openDiagBtn = $("openDiagnosticBtn");
  const quizView = $("diagQuizView");
  const resultView = $("diagResultView");
  let diagIndex = 0;
  let diagCorrect = 0;
  let lastFocus = null;

  const diagQs = () => t("diagQs");

  function renderDiagnosticQuestion() {
    const item = diagQs()[diagIndex];
    $("diagProgressLabel").textContent = fmt("diagProgress", { i: diagIndex + 1, n: diagQs().length });
    $("diagProgressFill").style.width = `${((diagIndex + 1) / diagQs().length) * 100}%`;
    $("diagQuestionText").textContent = item.q;
    const box = $("diagOptions");
    box.innerHTML = "";
    item.o.forEach((text, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "diag-option-btn";
      btn.textContent = text;
      btn.addEventListener("click", () => {
        if (idx === item.a) diagCorrect += 1;
        diagIndex += 1;
        if (diagIndex < diagQs().length) renderDiagnosticQuestion();
        else showDiagnosticResult();
      });
      box.appendChild(btn);
    });
  }

  function showDiagnosticResult() {
    $("diagEstBand").textContent = `${diagCorrect}/${diagQs().length}`;
    $("diagScoreSummary").textContent = fmt("diagScore", { c: diagCorrect, n: diagQs().length });
    quizView.hidden = true;
    resultView.hidden = false;
    $("diagGuidesBtn").focus();
  }

  function resetDiagnostic() {
    diagIndex = 0;
    diagCorrect = 0;
    quizView.hidden = false;
    resultView.hidden = true;
    renderDiagnosticQuestion();
  }

  function openModal() {
    lastFocus = document.activeElement;
    resetDiagnostic();
    modal.hidden = false;
    $("closeDiagnosticBtn").focus();
  }

  function closeModal() {
    modal.hidden = true;
    if (lastFocus) lastFocus.focus();
  }

  openDiagBtn.addEventListener("click", openModal);
  $("closeDiagnosticBtn").addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  $("diagRetakeBtn").addEventListener("click", resetDiagnostic);
  $("diagGuidesBtn").addEventListener("click", () => {
    closeModal();
    scrollToId("guides");
  });
  $("diagJoinBtn").addEventListener("click", () => {
    closeModal();
    scrollToId("join");
  });
  document.addEventListener("keydown", (e) => {
    if (modal.hidden) return;
    if (e.key === "Escape") return closeModal();
    if (e.key === "Tab") {
      // keep focus inside the dialog
      const items = [...modal.querySelectorAll("button")].filter((b) => b.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  // 8. Apply language (runs last so every renderer above exists)
  function applyLanguage(lang) {
    currentLang = lang;
    localStorage.setItem(LANG_STORAGE_KEY, lang);
    document.documentElement.lang = HTML_LANG[lang];

    document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
    document.querySelectorAll("[data-i18n-ph]").forEach((el) => (el.placeholder = t(el.dataset.i18nPh)));
    document.querySelectorAll("[data-i18n-alt]").forEach((el) => (el.alt = t(el.dataset.i18nAlt)));
    document.querySelectorAll("[data-i18n-label]").forEach((el) =>
      el.setAttribute("aria-label", t(el.dataset.i18nLabel))
    );
    document.querySelectorAll("[data-i18n-content]").forEach((el) =>
      el.setAttribute("content", t(el.dataset.i18nContent))
    );
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      const active = btn.dataset.lang === lang;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    updateCalculator();
    updateListeningConverter(rawListeningRange.value);
    updateReadingConverter(rawReadingRange.value);
    if (!modal.hidden && !quizView.hidden) renderDiagnosticQuestion();
    if (!modal.hidden && !resultView.hidden) showDiagnosticResult();
    renderConfirmationText();
  }

  document.querySelectorAll(".lang-btn").forEach((btn) =>
    btn.addEventListener("click", () => applyLanguage(btn.dataset.lang))
  );

  applyLanguage(detectLang());
});
