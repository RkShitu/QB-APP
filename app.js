const $ = id => document.getElementById(id);
const DEFAULT_API_URL = "আপনার_script_url_এখানে_বসাবেন"; 

const S = {
  api: (localStorage.getItem("qbp_api") || DEFAULT_API_URL).trim(),
  isAdmin: sessionStorage.getItem("qbp_is_admin") === "1",
  rawData: { mcq: [], poly: [], cq: [] },
  classes: [], subjects: [], chapters: [],
  questions: [],
  paperMode: "CQ_MCQ", paperOutputMode: "question",
  paperQuestions: [], manualBreaks: new Set(),
  manualSelectedIds: new Set(),
  mock: { candidateName: "", chapterLabel: "", questions: [], answers: {}, secondsLeft: 0, timerId: null }
};

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const BN_DIGITS = ["০","১","২","৩","৪","৫","৬","৭","৮","৯"];
function formatSerialNum(num, style) {
  if (style === "bn") return String(num).replace(/\d/g, d => BN_DIGITS[Number(d)]);
  return String(num);
}
function getOptLabel(idx, style) {
  if (style === "bn") return `(${["ক","খ","গ","ঘ"][idx] || String.fromCharCode(65 + idx)})`;
  return `${String.fromCharCode(65 + idx)}.`;
}
function escWithMath(str) {
  const s = String(str ?? "");
  const parts = [];
  const regex = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$/g;
  let m, last = 0;
  while ((m = regex.exec(s)) !== null) {
    if (m.index > last) parts.push({ text: s.slice(last, m.index), math: false });
    parts.push({ text: m[0], math: true });
    last = m.index + m[0].length;
  }
  if (last < s.length) parts.push({ text: s.slice(last), math: false });
  return parts.map(p => p.math ? p.text : esc(p.text)).join("");
}
function renderMath(el = document.body) {
  if (window.renderMathInElement) {
    try {
      window.renderMathInElement(el, {
        delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }],
        throwOnError: false
      });
    } catch (_) {}
  }
}
let toastQueue = [], toastBusy = false;
function msg(t) { toastQueue.push(t); if (!toastBusy) flushToast(); }
function flushToast() {
  const t = toastQueue.shift();
  if (!t) { toastBusy = false; return; }
  toastBusy = true;
  const x = $("toast");
  if (!x) { toastBusy = false; return; }
  x.textContent = t; x.classList.add("show");
  setTimeout(() => { x.classList.remove("show"); setTimeout(flushToast, 250); }, 3000);
}

function setLoading(on) { if ($("globalLoader")) $("globalLoader").classList.toggle("hidden", !on); }
function setBgDock(visible, title = "", pct = 0, subText = "") {
  const dock = $("bgTaskDock");
  if (!dock) return;
  dock.classList.toggle("hidden", !visible);
  if (title) $("bgTaskTitle").textContent = title;
  if ($("bgTaskFill")) $("bgTaskFill").style.pct = `${pct}%`;
  if (subText) $("bgTaskText").textContent = subText;
}

function jsonpRequest(action, data = {}, timeoutMs = 35000) {
  return new Promise((resolve, reject) => {
    const cleanUrl = String(S.api || "").trim();
    if (!cleanUrl) return reject(new Error("Settings থেকে Apps Script URL যুক্ত করুন।"));
    const cb = "qbp_" + Date.now() + "_" + Math.floor(Math.random() * 999999);
    const script = document.createElement("script");
    const payload = encodeURIComponent(JSON.stringify({ action, ...data }));
    const timer = setTimeout(() => { clean(); reject(new Error("API timeout।")); }, timeoutMs);
    function clean() { clearTimeout(timer); delete window[cb]; if (script.parentNode) script.remove(); }
    window[cb] = r => { clean(); r && (r.ok || r.success) ? resolve(r) : reject(new Error(r?.error || r?.message || "API error")); };
    script.onerror = () => { clean(); reject(new Error("Apps Script API সংযোগ করা যায়নি।")); };
    const sep = cleanUrl.includes("?") ? "&" : "?";
    script.src = `${cleanUrl}${sep}payload=${payload}&callback=${cb}`;
    document.body.appendChild(script);
  });
}

async function api(action, data = {}, opts = {}) {
  const showLoader = opts.showLoader === true;
  const timeoutMs = opts.timeoutMs || 45000;
  if (showLoader) setLoading(true);
  try {
    if (!S.api) throw new Error("Settings থেকে Apps Script URL যুক্ত করুন।");
    const serialized = JSON.stringify({ action, ...data });
    const encodedLen = encodeURIComponent(serialized).length;
    if (encodedLen <= 4000 && !opts.forcePost) {
      try { return await jsonpRequest(action, data, timeoutMs); } catch (jErr) { if (encodedLen > 3000) {} else throw jErr; }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(S.api, { method: "POST", redirect: "follow", signal: controller.signal, headers: { "Content-Type": "text/plain;charset=utf-8" }, body: serialized });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const json = text ? JSON.parse(text) : {};
      if (!(json.ok || json.success)) throw new Error(json.error || json.message || "API error");
      return json;
    } catch (postErr) {
      clearTimeout(timer);
      if (encodedLen <= 4500) return await jsonpRequest(action, data, timeoutMs);
      throw postErr;
    }
  } finally { if (showLoader) setLoading(false); }
}

async function refresh() {
  if (!S.api) { conn(false, "সংযুক্ত নয়"); return false; }
  try {
    setLoading(true);
    const r = await api("loadAll");
    S.rawData = r;
    const allQuestions = [];
    
    // MCQ
    r.mcq.forEach((q, i) => {
      allQuestions.push({
        id: 'mcq_' + i, sheetName: 'MCQ', rowIndex: q._rowIndex, type: 'MCQ',
        class: q.Class, subject: q.Subject, chapter: q.Chapter, text: q.Question,
        options: [
          { text: q['Option A'], correct: q['Correct Answer'] === 'A' },
          { text: q['Option B'], correct: q['Correct Answer'] === 'B' },
          { text: q['Option C'], correct: q['Correct Answer'] === 'C' },
          { text: q['Option D'], correct: q['Correct Answer'] === 'D' }
        ].filter(o => o.text),
        marks: q.Marks || 1, difficulty: q.Difficulty || 'Medium',
        solution: {
          given: q['Solution Given'], formula: q['Solution Formula'],
          steps: [
            q['Step 1'] ? { label: 'Step 1', text: q['Step 1'] } : null,
            q['Step 2'] ? { label: 'Step 2', text: q['Step 2'] } : null,
            q['Step 3'] ? { label: 'Step 3', text: q['Step 3'] } : null
          ].filter(Boolean),
          finalAnswer: q['Final Answer']
        }
      });
    });
    // Poly
    r.poly.forEach((q, i) => {
      let polyText = q.Question + '\n' + (q['Statement i']?`i. ${q['Statement i']}\n`:'') + (q['Statement ii']?`ii. ${q['Statement ii']}\n`:'') + (q['Statement iii']?`iii. ${q['Statement iii']}\n`:'') + (q.Footer?q.Footer:'');
      allQuestions.push({
        id: 'poly_' + i, sheetName: 'Poly_MCQ', rowIndex: q._rowIndex, type: 'MCQ',
        class: q.Class, subject: q.Subject, chapter: q.Chapter, text: polyText,
        options: [
          { text: q['Option A'], correct: q['Correct Answer'] === 'A' },
          { text: q['Option B'], correct: q['Correct Answer'] === 'B' },
          { text: q['Option C'], correct: q['Correct Answer'] === 'C' },
          { text: q['Option D'], correct: q['Correct Answer'] === 'D' }
        ].filter(o => o.text),
        marks: q.Marks || 1, difficulty: q.Difficulty || 'Medium'
      });
    });
    // CQ
    r.cq.forEach((q, i) => {
      allQuestions.push({
        id: 'cq_' + i, sheetName: 'CQ', rowIndex: q._rowIndex, type: 'CQ',
        class: q.Class, subject: q.Subject, chapter: q.Chapter, text: q['Main Question'],
        subQuestions: [
          { label: 'ক', text: q['Sub Question A'], marks: 1 },
          { label: 'খ', text: q['Sub Question B'], marks: 2 },
          { label: 'গ', text: q['Sub Question C'], marks: 3 },
          { label: 'ঘ', text: q['Sub Question D'], marks: 4 }
        ].filter(sq => sq.text),
        marks: q.Marks || 10,
        solution: {
          steps: [
            q['Step 1'] ? { label: 'Step 1', text: q['Step 1'] } : null,
            q['Step 2'] ? { label: 'Step 2', text: q['Step 2'] } : null,
            q['Step 3'] ? { label: 'Step 3', text: q['Step 3'] } : null
          ].filter(Boolean),
          finalAnswer: q['Final Answer']
        }
      });
    });

    S.questions = allQuestions;
    S.classes = [...new Set(allQuestions.map(q => q.class).filter(Boolean))].map(c => ({ id: c, name: c }));
    S.subjects = [...new Set(allQuestions.map(q => q.subject).filter(Boolean))].map(s => ({ id: s, name: s }));
    S.chapters = [...new Set(allQuestions.map(q => q.chapter).filter(Boolean))].map(c => ({ id: c, name: c }));

    renderAll();
    conn(true, "Google Sheets সংযুক্ত");
    if ($("sideCounts")) $("sideCounts").textContent = `${S.questions.length} প্রশ্ন লোড হয়েছে`;
    return true;
  } catch (e) {
    conn(false, "সংযোগ ব্যর্থ");
    msg("ডাটা লোড ব্যর্থ: " + e.message);
    return false;
  } finally { setLoading(false); }
}

function conn(ok, t) {
  if ($("status")) { $("status").textContent = t; $("status").classList.toggle("ok", ok); }
  if ($("sideStatus")) { $("sideStatus").textContent = ok ? "সংযুক্ত" : "সংযুক্ত নয়"; $("sideStatus").classList.toggle("ok", ok); }
}

function nav(v) {
  document.querySelectorAll(".view").forEach(x => x.classList.remove("active"));
  if ($("view-" + v)) $("view-" + v).classList.add("active");
  document.querySelectorAll(".nav").forEach(x => x.classList.toggle("active", x.dataset.view === v));
  const titles = { dashboard: "হোম / ড্যাশবোর্ড", bank: "প্রশ্ন ব্যাংক", mocktest: "মডেল টেস্ট", paper: "প্রশ্নপত্র", entry: "নতুন প্রশ্ন", settings: "সেটিংস" };
  if ($("crumb")) $("crumb").textContent = titles[v] || v;
  if ($("sidebar")) $("sidebar").classList.remove("open");
  if (v === "paper") { renderManualFilters(); renderManualCards(); }
}

document.querySelectorAll("[data-view]").forEach(x => x.onclick = () => nav(x.dataset.view));
if ($("menu")) $("menu").onclick = () => $("sidebar").classList.toggle("open");
if ($("refreshBtn")) $("refreshBtn").onclick = () => refresh();

// Admin
function applyAdminState() {
  const logged = S.isAdmin;
  if ($("adminBadge")) { $("adminBadge").textContent = logged ? "🔓 Admin" : "🔒 Public"; $("adminBadge").classList.toggle("ok", logged); }
  if ($("sidebarAdminBtn")) $("sidebarAdminBtn").textContent = logged ? "🔒 লগআউট" : "🔐 অ্যাডমিন লগইন";
  if ($("topAdminToggleBtn")) $("topAdminToggleBtn").textContent = logged ? "🔒 লগআউট" : "🔐 লগইন";
  if ($("adminMenuSection")) $("adminMenuSection").classList.toggle("hidden", !logged);
  document.querySelectorAll(".admin-only-ui").forEach(el => el.classList.toggle("hidden", !logged));
}
function openAdminLoginModal() {
  if (S.isAdmin) { S.isAdmin = false; sessionStorage.removeItem("qbp_is_admin"); applyAdminState(); msg("লগআউট সম্পন্ন"); return; }
  $("adminPassInput").value = ""; $("adminLoginModal").classList.remove("hidden"); $("adminPassInput").focus();
}
if ($("sidebarAdminBtn")) $("sidebarAdminBtn").onclick = openAdminLoginModal;
if ($("topAdminToggleBtn")) $("topAdminToggleBtn").onclick = openAdminLoginModal;
if ($("cancelAdminLogin")) $("cancelAdminLogin").onclick = () => $("adminLoginModal").classList.add("hidden");

if ($("adminLoginForm")) {
  $("adminLoginForm").onsubmit = async e => {
    e.preventDefault();
    const pw = $("adminPassInput").value.trim();
    try {
      setLoading(true);
      const res = await api("verifyLogin", { pass: pw });
      if (res.valid) {
        S.isAdmin = true; sessionStorage.setItem("qbp_is_admin", "1");
        $("adminLoginModal").classList.add("hidden"); applyAdminState();
        msg("অ্যাডমিন প্যানেল আনলক হয়েছে!");
      } else { msg("ভুল পাসওয়ার্ড!"); }
    } catch (err) { msg(err.message); } finally { setLoading(false); }
  };
}

function renderAll() {
  if ($("sQuestions")) $("sQuestions").textContent = S.questions.length;
  if ($("sMCQ")) $("sMCQ").textContent = S.questions.filter(q => q.type === "MCQ").length;
  if ($("sCQ")) $("sCQ").textContent = S.questions.filter(q => q.type === "CQ").length;
  
  // Auto scroll
  const track = $("autoScrollTrack");
  if (track) {
    const recent = S.questions.slice(-8).reverse();
    if (!recent.length) { track.innerHTML = `<div class="empty">কোনো প্রশ্ন নেই।</div>`; }
    else {
      const html = recent.map((q, idx) => `
        <div class="scroll-q-item" style="min-width:200px;padding:8px;background:#f8fafc;border:1px solid var(--border);border-radius:6px;">
          <b>${formatSerialNum(idx + 1, "bn")}. ${esc(q.text).slice(0, 80)}</b>
          <small style="color:#64748b;display:block;margin-top:4px">${esc(q.class || '')} • ${esc(q.subject || '')}</small>
        </div>`).join("");
      track.innerHTML = html;
    }
  }
  renderBank(); renderManualFilters(); renderManualCards();
  applyAdminState();
}

function renderBank() {
  const grid = $("cardViewWrap");
  if (!grid) return;
  const q = $("search").value.toLowerCase().trim();
  const cls = $("fClass").value, sub = $("fSubject").value, chap = $("fChapter").value, type = $("fType").value;
  
  const filtered = S.questions.filter(x => {
    return (!q || [x.text, x.class, x.subject].join(" ").toLowerCase().includes(q))
      && (!cls || x.class === cls)
      && (!sub || x.subject === sub)
      && (!chap || x.chapter === chap)
      && (!type || x.type === type);
  });
  
  if ($("bankEmpty")) $("bankEmpty").classList.toggle("hidden", filtered.length > 0);
  grid.innerHTML = filtered.map(x => `
    <div class="q-card">
      <div class="qc-top">
        <span class="badge">${esc(x.type)}</span>
        <span>${x.marks||1} নম্বর</span>
      </div>
      <div class="qc-body"><b>${escWithMath(x.text).replace(/\n/g,"<br>")}</b></div>
      <div class="qc-meta">${esc(x.class||'—')} › ${esc(x.subject||'—')} › ${esc(x.chapter||'—')}</div>
    </div>`).join("");
  renderMath(grid);
}

if ($("fClass")) {
  $("fClass").innerHTML = `<option value="">সব শ্রেণি</option>` + S.classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  $("fClass").onchange = renderBank;
  $("fSubject").onchange = renderBank;
  $("fChapter").onchange = renderBank;
  $("fType").onchange = renderBank;
  $("search").oninput = renderBank;
  $("resetFiltersBtn").onclick = () => { $("search").value=""; $("fClass").value=""; $("fSubject").value=""; $("fChapter").value=""; $("fType").value=""; renderBank(); };
}

// PAPER
function renderManualFilters() {
  if ($("mClass")) $("mClass").innerHTML = `<option value="">সব শ্রেণি</option>` + S.classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  if ($("mSubject")) $("mSubject").innerHTML = `<option value="">সব বিষয়</option>` + S.subjects.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("");
}
function renderManualCards() {
  const grid = $("manualCardsGrid");
  if (!grid) return;
  const cls = $("mClass").value, sub = $("mSubject").value, type = $("mType").value;
  const filtered = S.questions.filter(x => (!cls || x.class === cls) && (!sub || x.subject === sub) && (!type || x.type === type));
  
  if ($("manualCountText")) $("manualCountText").textContent = `${filtered.length} টি • নির্বাচিত: ${S.manualSelectedIds.size}`;
  if ($("manualEmpty")) $("manualEmpty").classList.toggle("hidden", filtered.length > 0);
  
  grid.innerHTML = filtered.map((x, i) => {
    const picked = S.manualSelectedIds.has(x.id);
    return `<div class="q-card ${picked ? 'picked-card' : ''}" onclick="toggleManualPick('${x.id}')">
      <div class="qc-top">
        <input type="checkbox" ${picked ? 'checked' : ''} onclick="event.stopPropagation(); toggleManualPick('${x.id}')">
        <span class="badge">${esc(x.type)}</span>
      </div>
      <div class="qc-body"><b>${escWithMath(x.text).slice(0,100)}</b></div>
      <div class="qc-meta">${esc(x.class)} • ${esc(x.subject)}</div>
    </div>`;
  }).join("");
}
window.toggleManualPick = id => {
  if (S.manualSelectedIds.has(id)) S.manualSelectedIds.delete(id); else S.manualSelectedIds.add(id);
  renderManualCards();
};
if ($("mClass")) {
  $("mClass").onchange = renderManualCards; $("mSubject").onchange = renderManualCards; $("mType").onchange = renderManualCards;
  $("selectAllManualVisible").onchange = (e) => {
    const cls = $("mClass").value, sub = $("mSubject").value, type = $("mType").value;
    const filtered = S.questions.filter(x => (!cls || x.class === cls) && (!sub || x.subject === sub) && (!type || x.type === type));
    if (e.target.checked) filtered.forEach(x => S.manualSelectedIds.add(x.id)); else S.manualSelectedIds.clear();
    renderManualCards();
  };
  $("applyManualToPaperBtn").onclick = () => {
    if (!S.manualSelectedIds.size) return msg("প্রশ্ন বেছে নিন।");
    S.paperQuestions = S.questions.filter(x => S.manualSelectedIds.has(x.id)).map(q => ({ ...q, section: q.type }));
    switchPaperSubTab("preview"); renderPaper();
  };
}

function switchPaperSubTab(tab) {
  document.querySelectorAll("[data-ptab]").forEach(btn => btn.classList.toggle("active", btn.dataset.ptab === tab));
  if (tab === "manual") { $("paperTab-manual").classList.remove("hidden"); $("paperTab-preview").classList.add("hidden"); }
  else { $("paperTab-manual").classList.add("hidden"); $("paperTab-preview").classList.remove("hidden"); renderPaper(); }
}
document.querySelectorAll("[data-ptab]").forEach(btn => { btn.onclick = () => switchPaperSubTab(btn.dataset.ptab); });

function buildQuestionBlockHtml(q, idx, serialStyle) {
  const qNumLabel = formatSerialNum(idx + 1, serialStyle);
  const isCq = (q.section === "CQ" || q.type === "CQ");
  return `<div class="qblock">
    <span class="qtitle"><span class="q-serial-num">${qNumLabel}.</span> ${escWithMath(q.text).replace(/\n/g, "<br>")}</span>
    <small class="${isCq ? 'cq-mark-tag' : 'mcq-mark-tag'}">[${formatSerialNum(q.marks || 1, serialStyle)}]</small>
    ${q.options?.length ? `<div class="opts">${q.options.map((o,j) => `<div class="mcq-opt-cell"><b>${getOptLabel(j, serialStyle)}</b> ${escWithMath(o.text)}</div>`).join("")}</div>` : ""}
    ${q.subQuestions?.length ? `<div class="subqs">${q.subQuestions.map((s,sj) => `<div><b>(${esc(s.label)})</b> ${escWithMath(s.text)}</div>`).join("")}</div>` : ""}
  </div>`;
}

function renderPaper() {
  const preview = $("paperPreview");
  if (!preview) return;
  const serialStyle = $("optSerialStyle").value, col = Number($("paperColumns").value) || 2;
  const mode = S.paperOutputMode || "question";
  
  const totalMarks = S.paperQuestions.reduce((a, q) => a + (Number(q.marks) || 1), 0);
  if ($("paperStatsStrip")) {
    $("paperStatsStrip").classList.remove("hidden");
    $("paperStatsStrip").innerHTML = `<span>মোড: <b>${mode === "answer_key" ? "Answer Key" : mode === "with_explanation" ? "With Solution" : "Question Paper"}</b></span><span>মোট: <b>${S.paperQuestions.length}</b></span><span>নম্বর: <b>${totalMarks}</b></span>`;
  }

  if (mode === "answer_key") {
    preview.innerHTML = `<div class="paperhead"><h2>${esc($("pInstitution").value || "Institution")}</h2><h3>উত্তরমালা (Answer Key)</h3></div>
      <table style="width:100%;border-collapse:collapse;margin-top:10px;font-size:0.9em">
      ${S.paperQuestions.map((q, i) => `<tr><td style="border:1px solid #ccc;padding:4px">${formatSerialNum(i+1, serialStyle)}</td><td style="border:1px solid #ccc;padding:4px">${q.type === 'MCQ' ? (getOptLabel(q.options.findIndex(o => o.correct), serialStyle)) : 'সৃজনশীল'}</td></tr>`).join("")}
      </table>`;
    return;
  }

  let bodyHtml = "";
  if (mode === "with_explanation") {
    bodyHtml = S.paperQuestions.map((q, i) => {
      let html = buildQuestionBlockHtml(q, i, serialStyle);
      if (q.solution && (q.solution.given || q.solution.finalAnswer)) {
         html += `<div class="solution-card"><div class="solution-card-header">🧮 সমাধান</div><div class="solution-body">`;
         if (q.solution.given) html += `<div class="sol-given">${escWithMath(q.solution.given)}</div>`;
         if (q.solution.steps && q.solution.steps.length) html += `<div class="sol-steps">${q.solution.steps.map(s => `<div class="sol-step"><div class="sol-step-label">${s.label}</div><div class="sol-step-text">${escWithMath(s.text)}</div></div>`).join("")}</div>`;
         if (q.solution.finalAnswer) html += `<div class="sol-final"><span class="sol-final-icon">✅</span><div class="sol-final-content">${escWithMath(q.solution.finalAnswer)}</div></div>`;
         html += `</div></div>`;
      }
      return html;
    }).join("");
  } else {
    bodyHtml = S.paperQuestions.map((q, i) => buildQuestionBlockHtml(q, i, serialStyle)).join("");
  }

  preview.innerHTML = `<div class="paperhead"><h2>${esc($("pInstitution").value || "Institution Name")}</h2><h3>${esc($("pExam").value || "Examination")} — ${esc($("pExamYear").value || "")}</h3>
    <div class="paper-meta-row"><span>শ্রেণি: ${esc($("mClass").selectedOptions[0]?.text || "")}</span><span>পূর্ণমান: ${esc($("pMarks").value || "")}</span></div></div>
    <div class="paperbody" style="column-count:${col};column-gap:16px">${bodyHtml}</div>`;
  renderMath(preview);
}

document.querySelectorAll("[data-paper-mode]").forEach(btn => {
  btn.onclick = () => { S.paperOutputMode = btn.dataset.paperMode; document.querySelectorAll("[data-paper-mode]").forEach(b => b.classList.toggle("active", b === btn)); renderPaper(); };
});
if ($("savePaperPdfBtn")) $("savePaperPdfBtn").onclick = () => window.print();

// MODAL / ENTRY
document.querySelectorAll("[data-open-entry]").forEach(btn => {
  btn.onclick = () => {
    if (!S.isAdmin) return msg("শুধুমাত্র অ্যাডমিন।");
    openQ(null, btn.dataset.openEntry);
  };
});

function openQ(item, type) {
  $("modalTitle").textContent = type === 'CQ' ? "নতুন CQ" : type === 'MCQ_POLY' ? "নতুন Poly MCQ" : "নতুন MCQ";
  $("modal").classList.remove("hidden");
  
  let fields = `
    <div class="qformgrid">
      <div class="formgroup"><label>শ্রেণি</label><input name="class" required></div>
      <div class="formgroup"><label>বিষয়</label><input name="subject" required></div>
      <div class="formgroup"><label>অধ্যায়</label><input name="chapter"></div>
      <div class="formgroup wide"><label>প্রশ্ন (LaTeX সমর্থিত)</label><textarea name="text" required></textarea></div>
  `;
  
  if (type === 'MCQ_POLY') {
    fields += `<div class="formgroup wide"><label>Statement i</label><input name="p1"></div>
               <div class="formgroup wide"><label>Statement ii</label><input name="p2"></div>
               <div class="formgroup wide"><label>Statement iii</label><input name="p3"></div>
               <div class="formgroup wide"><label>Footer</label><input name="footer" value="নিচের কোনটি সঠিক?"></div>`;
  }
  
  if (type === 'MCQ' || type === 'MCQ_POLY') {
    fields += `<div class="formgroup"><label>Option A</label><input name="oA"></div>
               <div class="formgroup"><label>Option B</label><input name="oB"></div>
               <div class="formgroup"><label>Option C</label><input name="oC"></div>
               <div class="formgroup"><label>Option D</label><input name="oD"></div>
               <div class="formgroup"><label>Correct (A/B/C/D)</label><input name="ans" value="A"></div>`;
  }
  
  if (type === 'CQ') {
    fields += `<div class="formgroup wide"><label>Sub A</label><input name="cq_a"></div>
               <div class="formgroup wide"><label>Sub B</label><input name="cq_b"></div>
               <div class="formgroup wide"><label>Sub C</label><input name="cq_c"></div>
               <div class="formgroup wide"><label>Sub D</label><input name="cq_d"></div>`;
  }

  fields += `<div class="formgroup"><label>Marks</label><input name="marks" type="number" value="${type==='CQ'?10:1}"></div></div>`;
  $("questionFields").innerHTML = fields;
  $("questionForm").dataset.type = type;
}

$("closeModal").onclick = $("cancelModal").onclick = () => $("modal").classList.add("hidden");

if ($("questionForm")) {
  $("questionForm").onsubmit = async e => {
    e.preventDefault();
    const type = e.currentTarget.dataset.type;
    const fd = new FormData(e.currentTarget);
    const raw = Object.fromEntries(fd.entries());
    let sheetName = 'MCQ', data = {};

    if (type === 'MCQ') {
      sheetName = 'MCQ';
      data = { 'Class': raw.class, 'Subject': raw.subject, 'Chapter': raw.chapter, 'Question': raw.text, 'Option A': raw.oA, 'Option B': raw.oB, 'Option C': raw.oC, 'Option D': raw.oD, 'Correct Answer': raw.ans, 'Marks': raw.marks };
    } else if (type === 'MCQ_POLY') {
      sheetName = 'Poly_MCQ';
      data = { 'Class': raw.class, 'Subject': raw.subject, 'Chapter': raw.chapter, 'Question': raw.text, 'Statement i': raw.p1, 'Statement ii': raw.p2, 'Statement iii': raw.p3, 'Footer': raw.footer, 'Option A': raw.oA, 'Option B': raw.oB, 'Option C': raw.oC, 'Option D': raw.oD, 'Correct Answer': raw.ans, 'Marks': raw.marks };
    } else if (type === 'CQ') {
      sheetName = 'CQ';
      data = { 'Class': raw.class, 'Subject': raw.subject, 'Chapter': raw.chapter, 'Main Question': raw.text, 'Sub Question A': raw.cq_a, 'Sub Question B': raw.cq_b, 'Sub Question C': raw.cq_c, 'Sub Question D': raw.cq_d, 'Marks': raw.marks };
    }

    try {
      setLoading(true);
      await api("saveRow", { sheetName, data });
      $("modal").classList.add("hidden");
      await refresh();
      msg("সফলভাবে Google Sheet-এ সেভ হয়েছে!");
    } catch (err) { msg(err.message); } finally { setLoading(false); }
  };
}

// SETTINGS
if ($("saveApiBtn")) $("saveApiBtn").onclick = () => { localStorage.setItem("qbp_api", $("apiUrlInput").value.trim()); S.api = $("apiUrlInput").value.trim(); refresh(); };

// STARTUP
applyAdminState();
refresh();
