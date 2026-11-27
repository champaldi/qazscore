document.addEventListener("DOMContentLoaded", () => {
  const STORAGE_KEY = "qazscore_bookings";

  // 1. Scroll-triggered reveal animations
  const revealElements = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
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

  // 2. Instruments Module: Bilingual i18n + Tab Switching + Converters
  const i18n = {
    en: {
      instEyebrow: "Instruments",
      instTitle: "Know your band score.",
      instSubtitle:
        "Convert correct answers into an official band score and calculate your overall IELTS result with official rounding.",
      cardOverallTitle: "Overall IELTS Band Calculator",
      cardOverallDesc:
        "Average of four skill scores, rounded using official IELTS rounding rules.",
      cardListeningTitle: "Listening Band Calculator",
      cardListeningDesc:
        "Enter your correct answers out of 40 and get your Listening band score.",
      cardReadingTitle: "Reading Band Calculator",
      cardReadingDesc:
        "Enter correct answers out of 40 for Academic or General Training Reading.",
      skillListening: "Listening",
      skillReading: "Reading",
      skillWriting: "Writing",
      skillSpeaking: "Speaking",
      overallEyebrow: "Official Overall Band",
      useBaselineBtn: "Use as Baseline & Book",
      correctAnswersLabel: "Correct Answers (out of 40)",
      listeningHint:
        "Based on standard IELTS Listening 40-question conversion (same scale for Academic & General Training).",
      listeningResultEyebrow: "Listening Band Score",
      readingTypeLabel: "Exam Module",
      modeAcademic: "Academic",
      modeGeneral: "General Training",
      readingHint:
        "Academic and General Training Reading use different raw-to-band thresholds.",
      readingResultEyebrow: "Reading Band Score",
      applyToOverallBtn: "Apply to Overall Calculator",
    },
    ru: {
      instEyebrow: "Инструменты",
      instTitle: "Узнай свой балл",
      instSubtitle:
        "Переведи правильные ответы в балл и посчитай общий балл с официальным округлением.",
      cardOverallTitle: "Калькулятор общего балла IELTS",
      cardOverallDesc:
        "Среднее из четырёх баллов по навыкам, округлённое так, как округляет IELTS.",
      cardListeningTitle: "Калькулятор баллов Listening",
      cardListeningDesc:
        "Введи число правильных ответов из 40 и узнай балл по Listening.",
      cardReadingTitle: "Калькулятор баллов Reading",
      cardReadingDesc:
        "Введи число правильных ответов из 40 и узнай балл по Reading для Academic или General Training.",
      skillListening: "Listening",
      skillReading: "Reading",
      skillWriting: "Writing",
      skillSpeaking: "Speaking",
      overallEyebrow: "Официальный общий балл",
      useBaselineBtn: "Использовать как базу и забронировать",
      correctAnswersLabel: "Правильные ответы (из 40)",
      listeningHint:
        "По официальной шкале перевода IELTS Listening из 40 вопросов (единая для Academic и General Training).",
      listeningResultEyebrow: "Балл за Listening",
      readingTypeLabel: "Модуль экзамена",
      modeAcademic: "Academic",
      modeGeneral: "General Training",
      readingHint:
        "Для Academic и General Training Reading применяются разные таблицы перевода баллов.",
      readingResultEyebrow: "Балл за Reading",
      applyToOverallBtn: "Подставить в общий калькулятор",
    },
  };

  let currentLang = "en";
  let readingMode = "academic";

  const calcListening = document.getElementById("calcListening");
  const calcReading = document.getElementById("calcReading");
  const calcWriting = document.getElementById("calcWriting");
  const calcSpeaking = document.getElementById("calcSpeaking");

  const valListening = document.getElementById("valListening");
  const valReading = document.getElementById("valReading");
  const valWriting = document.getElementById("valWriting");
  const valSpeaking = document.getElementById("valSpeaking");

  const calcOverall = document.getElementById("calcOverall");
  const calcCefr = document.getElementById("calcCefr");
  const calcRaw = document.getElementById("calcRaw");
  const applyBaselineBtn = document.getElementById("applyBaselineBtn");

  // Listening converter elements
  const rawListeningRange = document.getElementById("rawListeningRange");
  const rawListeningNum = document.getElementById("rawListeningNum");
  const listeningBandOut = document.getElementById("listeningBandOut");
  const listeningAccuracyOut = document.getElementById("listeningAccuracyOut");
  const listeningNextTier = document.getElementById("listeningNextTier");
  const sendListeningBtn = document.getElementById("sendListeningBtn");

  // Reading converter elements
  const rawReadingRange = document.getElementById("rawReadingRange");
  const rawReadingNum = document.getElementById("rawReadingNum");
  const readingBandOut = document.getElementById("readingBandOut");
  const readingAccuracyOut = document.getElementById("readingAccuracyOut");
  const readingNextTier = document.getElementById("readingNextTier");
  const sendReadingBtn = document.getElementById("sendReadingBtn");

  function getCefrLabel(band) {
    if (currentLang === "ru") {
      if (band >= 8.5) return "CEFR C2 · Экспертный уровень";
      if (band >= 7.0) return "CEFR C1 · Продвинутый уровень";
      if (band >= 5.5) return "CEFR B2 · Уверенный уровень";
      return "CEFR B1 · Базовый уровень";
    }
    if (band >= 8.5) return "CEFR C2 · Expert User";
    if (band >= 7.0) return "CEFR C1 · Very Good User";
    if (band >= 5.5) return "CEFR B2 · Competent User";
    return "CEFR B1 · Modest User";
  }

  function updateCalculator() {
    const l = parseFloat(calcListening.value);
    const r = parseFloat(calcReading.value);
    const w = parseFloat(calcWriting.value);
    const s = parseFloat(calcSpeaking.value);

    valListening.textContent = l.toFixed(1);
    valReading.textContent = r.toFixed(1);
    valWriting.textContent = w.toFixed(1);
    valSpeaking.textContent = s.toFixed(1);

    const avg = (l + r + w + s) / 4;
    const rounded = Math.round(avg * 2) / 2;

    calcOverall.textContent = rounded.toFixed(1);
    calcCefr.textContent = getCefrLabel(rounded);
    calcRaw.textContent =
      currentLang === "ru"
        ? `Среднее: ${avg.toFixed(2)} · Округление до 0.5`
        : `Raw average: ${avg.toFixed(2)} · Rounds to nearest 0.5`;
  }

  const LISTENING_TABLE = [
    [39, 9.0],
    [37, 8.5],
    [35, 8.0],
    [32, 7.5],
    [30, 7.0],
    [26, 6.5],
    [23, 6.0],
    [18, 5.5],
    [16, 5.0],
    [13, 4.5],
    [11, 4.0],
    [8, 3.5],
    [6, 3.0],
    [4, 2.5],
    [1, 1.0],
    [0, 0.0],
  ];

  const READING_ACADEMIC_TABLE = [
    [39, 9.0],
    [37, 8.5],
    [35, 8.0],
    [33, 7.5],
    [30, 7.0],
    [27, 6.5],
    [23, 6.0],
    [19, 5.5],
    [15, 5.0],
    [13, 4.5],
    [10, 4.0],
    [8, 3.5],
    [6, 3.0],
    [4, 2.5],
    [1, 1.0],
    [0, 0.0],
  ];

  const READING_GENERAL_TABLE = [
    [40, 9.0],
    [39, 8.5],
    [37, 8.0],
    [36, 7.5],
    [34, 7.0],
    [32, 6.5],
    [30, 6.0],
    [27, 5.5],
    [23, 5.0],
    [19, 4.5],
    [15, 4.0],
    [12, 3.5],
    [9, 3.0],
    [6, 2.5],
    [1, 1.0],
    [0, 0.0],
  ];

  function lookupBand(score, table) {
    for (let i = 0; i < table.length; i++) {
      if (score >= table[i][0]) {
        const nextTier = i > 0 ? table[i - 1] : null;
        return { band: table[i][1], nextTier };
      }
    }
    return { band: 0.0, nextTier: table[table.length - 2] };
  }

  function clampRaw(val) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return 0;
    return Math.max(0, Math.min(40, n));
  }

  function updateListeningConverter(val) {
    const score = clampRaw(val);
    rawListeningRange.value = score;
    rawListeningNum.value = score;
    const { band, nextTier } = lookupBand(score, LISTENING_TABLE);
    const pct = Math.round((score / 40) * 100);

    listeningBandOut.textContent = band.toFixed(1);
    listeningAccuracyOut.textContent =
      currentLang === "ru"
        ? `${pct}% точность · ${score} / 40`
        : `${pct}% Accuracy · ${score} / 40`;
    listeningNextTier.textContent = nextTier
      ? currentLang === "ru"
        ? `${nextTier[0]}+ правильных дадут Band ${nextTier[1].toFixed(1)}`
        : `${nextTier[0]}+ correct reaches Band ${nextTier[1].toFixed(1)}`
      : currentLang === "ru"
      ? "Максимальный балл достигнут"
      : "Maximum band reached";
    return band;
  }

  function updateReadingConverter(val) {
    const score = clampRaw(val);
    rawReadingRange.value = score;
    rawReadingNum.value = score;
    const table =
      readingMode === "general" ? READING_GENERAL_TABLE : READING_ACADEMIC_TABLE;
    const { band, nextTier } = lookupBand(score, table);
    const pct = Math.round((score / 40) * 100);

    readingBandOut.textContent = band.toFixed(1);
    readingAccuracyOut.textContent =
      currentLang === "ru"
        ? `${pct}% точность · ${score} / 40`
        : `${pct}% Accuracy · ${score} / 40`;
    readingNextTier.textContent = nextTier
      ? currentLang === "ru"
        ? `${nextTier[0]}+ правильных дадут Band ${nextTier[1].toFixed(1)}`
        : `${nextTier[0]}+ correct reaches Band ${nextTier[1].toFixed(1)}`
      : currentLang === "ru"
      ? "Максимальный балл достигнут"
      : "Maximum band reached";
    return band;
  }

  function setActiveInstrument(name) {
    const panels = {
      overall: document.getElementById("panelOverall"),
      listening: document.getElementById("panelListening"),
      reading: document.getElementById("panelReading"),
    };

    document.querySelectorAll(".instrument-card").forEach((card) => {
      const isMatch = card.dataset.instrument === name;
      card.classList.toggle("is-active", isMatch);
      card.setAttribute("aria-selected", String(isMatch));
    });

    Object.entries(panels).forEach(([key, panel]) => {
      const isMatch = key === name;
      panel.hidden = !isMatch;
      if (isMatch) panel.classList.add("is-visible");
    });
  }

  function applyLanguage(lang) {
    currentLang = lang;
    const dict = i18n[lang];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (dict[key]) el.textContent = dict[key];
    });
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.lang === lang);
    });
    updateCalculator();
    updateListeningConverter(rawListeningRange.value);
    updateReadingConverter(rawReadingRange.value);
  }

  document.querySelectorAll(".lang-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyLanguage(btn.dataset.lang));
  });

  document.querySelectorAll(".instrument-card").forEach((card) => {
    card.addEventListener("click", () => {
      setActiveInstrument(card.dataset.instrument);
    });
  });

  document.querySelectorAll(".seg-btn[data-reading-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      readingMode = btn.dataset.readingMode;
      document.querySelectorAll(".seg-btn[data-reading-mode]").forEach((b) => {
        b.classList.toggle("is-active", b === btn);
      });
      updateReadingConverter(rawReadingRange.value);
    });
  });

  [calcListening, calcReading, calcWriting, calcSpeaking].forEach((input) => {
    input.addEventListener("input", updateCalculator);
  });

  rawListeningRange.addEventListener("input", (e) =>
    updateListeningConverter(e.target.value)
  );
  rawListeningNum.addEventListener("input", (e) =>
    updateListeningConverter(e.target.value)
  );

  rawReadingRange.addEventListener("input", (e) =>
    updateReadingConverter(e.target.value)
  );
  rawReadingNum.addEventListener("input", (e) =>
    updateReadingConverter(e.target.value)
  );

  sendListeningBtn.addEventListener("click", () => {
    const band = Math.max(4.0, parseFloat(listeningBandOut.textContent));
    calcListening.value = band.toFixed(1);
    updateCalculator();
    setActiveInstrument("overall");
  });

  sendReadingBtn.addEventListener("click", () => {
    const band = Math.max(4.0, parseFloat(readingBandOut.textContent));
    calcReading.value = band.toFixed(1);
    updateCalculator();
    setActiveInstrument("overall");
  });

  updateCalculator();
  updateListeningConverter(32);
  updateReadingConverter(30);

  // 3. Booking Configurator Elements
  const form = document.getElementById("bookingForm");
  const bookingLayout = document.querySelector(".booking-layout");
  const confirmationCard = document.getElementById("bookingConfirmation");
  const resetBtn = document.getElementById("resetBookingBtn");
  const downloadIcsBtn = document.getElementById("downloadIcsBtn");

  const sessionDateInput = document.getElementById("sessionDate");
  const moduleFocusSelect = document.getElementById("moduleFocus");
  const fullNameInput = document.getElementById("fullName");
  const emailInput = document.getElementById("email");
  const notesInput = document.getElementById("notes");

  const sumBand = document.getElementById("sumBand");
  const sumFormat = document.getElementById("sumFormat");
  const sumPlan = document.getElementById("sumPlan");
  const sumFocus = document.getElementById("sumFocus");
  const sumSchedule = document.getElementById("sumSchedule");
  const sumPrice = document.getElementById("sumPrice");

  const dateError = document.getElementById("dateError");
  const nameError = document.getElementById("nameError");
  const emailError = document.getElementById("emailError");

  const savedContainer = document.getElementById("savedReservations");
  const savedList = document.getElementById("savedList");
  const clearReservationsBtn = document.getElementById("clearReservationsBtn");

  let selectedPlanName = "Single Session";
  let selectedPlanPrice = null;
  let lastConfirmedBooking = null;

  // Default date to tomorrow
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isoTomorrow = tomorrow.toISOString().split("T")[0];
  sessionDateInput.min = isoTomorrow;
  sessionDateInput.value = isoTomorrow;

  function formatDateDisplay(isoDate) {
    if (!isoDate) return "Select a date";
    const [year, month, day] = isoDate.split("-").map(Number);
    const dateObj = new Date(year, month - 1, day);
    return dateObj.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function updateSummary() {
    const band = form.querySelector('input[name="targetBand"]:checked')?.value || "7.5";
    const formatInput = form.querySelector('input[name="format"]:checked');
    const format = formatInput?.value || "1-on-1 Coaching";
    const formatPrice = formatInput?.dataset.price || "$85 / session";
    const focus = moduleFocusSelect.value;
    const timeSlot = form.querySelector('input[name="timeSlot"]:checked')?.value || "09:00 AM";
    const dateLabel = formatDateDisplay(sessionDateInput.value);

    sumBand.textContent = `Band ${band}`;
    sumFormat.textContent = format;
    sumPlan.textContent = selectedPlanName;
    sumFocus.textContent = focus;
    sumSchedule.textContent = `${dateLabel} · ${timeSlot}`;
    sumPrice.textContent = selectedPlanPrice || formatPrice;
  }

  form.addEventListener("change", (e) => {
    if (e.target.name === "format") {
      selectedPlanName = "Single Session";
      selectedPlanPrice = null;
    }
    updateSummary();
  });
  sessionDateInput.addEventListener("input", updateSummary);
  updateSummary();

  // Apply Baseline from Calculator -> Booking Form
  applyBaselineBtn.addEventListener("click", () => {
    const summaryText = `Current baseline: Overall ${calcOverall.textContent} (L ${valListening.textContent}, R ${valReading.textContent}, W ${valWriting.textContent}, S ${valSpeaking.textContent}).`;
    notesInput.value = summaryText;
    document.getElementById("book").scrollIntoView({ behavior: "smooth" });
  });

  // Study Plan Selection -> Sync with Booking Configurator
  document.querySelectorAll(".select-plan-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedPlanName = btn.dataset.plan;
      selectedPlanPrice = btn.dataset.price;
      const oneOnOne = form.querySelector('input[name="format"][value="1-on-1 Coaching"]');
      if (oneOnOne) oneOnOne.checked = true;
      updateSummary();
      document.getElementById("book").scrollIntoView({ behavior: "smooth" });
    });
  });

  // 4. LocalStorage Persistence
  function loadBookings() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    } catch {
      return [];
    }
  }

  function renderSavedBookings() {
    const bookings = loadBookings();
    if (bookings.length === 0) {
      savedContainer.hidden = true;
      savedList.innerHTML = "";
      return;
    }

    savedContainer.hidden = false;
    savedList.innerHTML = "";
    bookings
      .slice()
      .reverse()
      .forEach((b) => {
        const card = document.createElement("div");
        card.className = "saved-item";
        card.innerHTML = `
          <div><strong>${b.referenceId}</strong> · ${b.plan}</div>
          <div>${b.format} · Target Band ${b.band}</div>
          <div>${b.dateLabel} at ${b.timeSlot}</div>
        `;
        savedList.appendChild(card);
      });
  }

  clearReservationsBtn.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY);
    renderSavedBookings();
  });
  renderSavedBookings();

  // 5. Validation & Submission
  function clearErrors() {
    dateError.textContent = "";
    nameError.textContent = "";
    emailError.textContent = "";
  }

  function validateForm() {
    clearErrors();
    let valid = true;

    if (!sessionDateInput.value) {
      dateError.textContent = "Please choose a preferred date.";
      valid = false;
    }

    const nameVal = fullNameInput.value.trim();
    if (nameVal.length < 2) {
      nameError.textContent = "Please enter your full name.";
      valid = false;
    }

    const emailVal = emailInput.value.trim();
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailPattern.test(emailVal)) {
      emailError.textContent = "Please enter a valid email address.";
      valid = false;
    }

    return valid;
  }

  function buildIcsContent(booking) {
    const [year, month, day] = booking.isoDate.split("-").map(Number);
    const [timePart, meridiem] = booking.timeSlot.split(" ");
    let [hours, minutes] = timePart.split(":").map(Number);
    if (meridiem === "PM" && hours !== 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;

    const pad = (n) => String(n).padStart(2, "0");
    const startStamp = `${year}${pad(month)}${pad(day)}T${pad(hours)}${pad(minutes)}00`;
    const endHour = hours + 1;
    const endStamp = `${year}${pad(month)}${pad(day)}T${pad(endHour)}${pad(minutes)}00`;
    const nowStamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";

    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//QazScore//IELTS Preparation Studio//EN",
      "BEGIN:VEVENT",
      `UID:${booking.referenceId}@qazscore.local`,
      `DTSTAMP:${nowStamp}`,
      `DTSTART:${startStamp}`,
      `DTEND:${endStamp}`,
      `SUMMARY:QazScore — ${booking.format} (${booking.plan})`,
      `DESCRIPTION:Target Band ${booking.band} | Focus: ${booking.focus} | Ref: ${booking.referenceId}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
  }

  downloadIcsBtn.addEventListener("click", () => {
    if (!lastConfirmedBooking) return;
    const ics = buildIcsContent(lastConfirmedBooking);
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `qazscore-${lastConfirmedBooking.referenceId.toLowerCase()}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!validateForm()) return;

    const band = form.querySelector('input[name="targetBand"]:checked').value;
    const format = form.querySelector('input[name="format"]:checked').value;
    const focus = moduleFocusSelect.value;
    const timeSlot = form.querySelector('input[name="timeSlot"]:checked').value;
    const isoDate = sessionDateInput.value;
    const dateLabel = formatDateDisplay(isoDate);
    const referenceId = "QAZ-" + Math.random().toString(36).substring(2, 7).toUpperCase();

    const booking = {
      referenceId,
      name: fullNameInput.value.trim(),
      email: emailInput.value.trim(),
      band,
      format,
      plan: selectedPlanName,
      focus,
      isoDate,
      dateLabel,
      timeSlot,
      createdAt: new Date().toISOString(),
    };

    lastConfirmedBooking = booking;
    const bookings = loadBookings();
    bookings.push(booking);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bookings));
    renderSavedBookings();

    document.getElementById("confName").textContent = booking.name;
    document.getElementById("confEmail").textContent = booking.email;
    document.getElementById("confDetails").innerHTML = `
      <div><strong>Reference:</strong> ${booking.referenceId}</div>
      <div><strong>Plan &amp; Format:</strong> ${booking.plan} · ${booking.format} (Target Band ${booking.band})</div>
      <div><strong>Focus:</strong> ${booking.focus}</div>
      <div><strong>Scheduled:</strong> ${booking.dateLabel} at ${booking.timeSlot}</div>
    `;

    bookingLayout.hidden = true;
    confirmationCard.hidden = false;
    confirmationCard.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  resetBtn.addEventListener("click", () => {
    form.reset();
    selectedPlanName = "Single Session";
    selectedPlanPrice = null;
    sessionDateInput.value = isoTomorrow;
    clearErrors();
    updateSummary();
    confirmationCard.hidden = true;
    bookingLayout.hidden = false;
  });
});

// 6. FAQ Accordion & 5-Question Mini-Diagnostic Modal
document.addEventListener("DOMContentLoaded", () => {
  // FAQ Accordion (single-open)
  const faqTriggers = document.querySelectorAll(".faq-trigger");
  faqTriggers.forEach((btn) => {
    btn.addEventListener("click", () => {
      const isExpanded = btn.getAttribute("aria-expanded") === "true";
      faqTriggers.forEach((other) => {
        other.setAttribute("aria-expanded", "false");
        const panel = other.nextElementSibling;
        if (panel) panel.hidden = true;
      });
      if (!isExpanded) {
        btn.setAttribute("aria-expanded", "true");
        const panel = btn.nextElementSibling;
        if (panel) panel.hidden = false;
      }
    });
  });

  // 5-Question Mini-Diagnostic Modal
  const DIAGNOSTIC_QUESTIONS = [
    {
      q: "1. Choose the most accurate Academic Task 2 collocation: 'Governments must ______ stricter emissions standards.'",
      options: ["enforce", "do", "make up", "push out"],
      answer: 0,
    },
    {
      q: "2. Which sentence uses inversion correctly for Band 8+ Grammatical Range?",
      options: [
        "Not only the policy reduced waste, it also saved funds.",
        "Not only did the policy reduce waste, but it also saved funds.",
        "Not only reduced the policy waste, but also saved funds.",
        "Hardly the policy reduced waste than funds were saved.",
      ],
      answer: 1,
    },
    {
      q: "3. In IELTS Reading, if a passage says 'Most urban commuters prefer rail,' and the statement says 'All commuters prefer rail,' the answer is:",
      options: ["TRUE", "FALSE", "NOT GIVEN", "Cannot be determined"],
      answer: 1,
    },
    {
      q: "4. Select the best Task 1 trend verb for a sudden sharp drop followed by recovery:",
      options: ["plateaued", "plummeted before rebounding", "gradually ascended", "stagnated"],
      answer: 1,
    },
    {
      q: "5. Which cohesive device introduces a concession in an academic essay?",
      options: ["Furthermore,", "Consequently,", "Admittedly,", "Specifically,"],
      answer: 2,
    },
  ];

  const modal = document.getElementById("diagnosticModal");
  const openDiagBtn = document.getElementById("openDiagnosticBtn");
  const closeDiagBtn = document.getElementById("closeDiagnosticBtn");
  const quizView = document.getElementById("diagQuizView");
  const resultView = document.getElementById("diagResultView");
  const progressLabel = document.getElementById("diagProgressLabel");
  const progressFill = document.getElementById("diagProgressFill");
  const questionText = document.getElementById("diagQuestionText");
  const optionsContainer = document.getElementById("diagOptions");
  const estBandEl = document.getElementById("diagEstBand");
  const scoreSummaryEl = document.getElementById("diagScoreSummary");
  const applyBookBtn = document.getElementById("diagApplyBookBtn");
  const retakeBtn = document.getElementById("diagRetakeBtn");
  const notesInput = document.getElementById("notes");

  let diagIndex = 0;
  let diagCorrect = 0;
  let estimatedBand = "7.0";

  function renderDiagnosticQuestion() {
    const item = DIAGNOSTIC_QUESTIONS[diagIndex];
    progressLabel.textContent = `Question ${diagIndex + 1} of ${DIAGNOSTIC_QUESTIONS.length}`;
    progressFill.style.width = `${((diagIndex + 1) / DIAGNOSTIC_QUESTIONS.length) * 100}%`;
    questionText.textContent = item.q;
    optionsContainer.innerHTML = "";

    item.options.forEach((optText, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "diag-option-btn";
      btn.textContent = optText;
      btn.addEventListener("click", () => {
        if (idx === item.answer) diagCorrect += 1;
        diagIndex += 1;
        if (diagIndex < DIAGNOSTIC_QUESTIONS.length) {
          renderDiagnosticQuestion();
        } else {
          showDiagnosticResult();
        }
      });
      optionsContainer.appendChild(btn);
    });
  }

  function showDiagnosticResult() {
    const bandMap = ["5.0", "5.5", "6.0", "6.5", "7.5", "8.0+"];
    estimatedBand = bandMap[diagCorrect] || "6.5";
    estBandEl.textContent = estimatedBand;
    scoreSummaryEl.textContent = `You answered ${diagCorrect} of ${DIAGNOSTIC_QUESTIONS.length} correctly.`;
    quizView.hidden = true;
    resultView.hidden = false;
  }

  function resetDiagnostic() {
    diagIndex = 0;
    diagCorrect = 0;
    quizView.hidden = false;
    resultView.hidden = true;
    renderDiagnosticQuestion();
  }

  openDiagBtn.addEventListener("click", () => {
    resetDiagnostic();
    modal.hidden = false;
  });

  closeDiagBtn.addEventListener("click", () => {
    modal.hidden = true;
  });

  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.hidden = true;
  });

  retakeBtn.addEventListener("click", resetDiagnostic);

  applyBookBtn.addEventListener("click", () => {
    if (notesInput) {
      notesInput.value = `Mini-Diagnostic result: ${diagCorrect}/${DIAGNOSTIC_QUESTIONS.length} correct (Estimated Band ${estimatedBand}).`;
    }
    modal.hidden = true;
    document.getElementById("book").scrollIntoView({ behavior: "smooth" });
  });
});
