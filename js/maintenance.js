import { state, commit, uid, todayIso, selectedVehicle, getScopedData, money, escapeHtml, dateLabel } from "./app.js";
import { openScanner, fileToAttachment, viewDocument, formatBytes } from "./scanner.js";
import { describeDraft } from "./receipt-parser.js";

// Attachments for the form currently on screen. Saved documents are referenced
// by id; new scans/files stay in memory until the entry is saved. `touched`
// holds the fields the user (or an earlier scan) has set, so a scan never
// overwrites them.
let draft = { keepIds: [], newDocs: [], touched: new Set() };

// Form fields a scanned document can pre-fill, in form order.
const SCAN_FIELDS = ["date", "mileage", "category", "title", "provider", "cost", "nextDueMileage", "nextDueDate", "notes"];

// The Add/Edit Maintenance panel above the history: whether it is expanded and
// which saved entry (if any) it is editing. Kept across re-renders so a
// background cloud sync doesn't snap an open panel shut; reset when the user
// navigates to the view, so it always starts collapsed.
let panel = { open: false, editId: null };

export function initMaintenanceView(root) {
  const vehicle = selectedVehicle();
  const scoped = getScopedData(vehicle?.id);
  if (state.viewChanged) panel = { open: false, editId: null };
  const editing = panel.editId
    ? state.db.maintenance.find(m => m.id === panel.editId && m.vehicleId === vehicle?.id) || null
    : null;
  if (panel.editId && !editing) panel = { open: false, editId: null }; // deleted elsewhere, or vehicle switched
  const spent = scoped.maintenance.reduce((s, m) => s + Number(m.cost || 0), 0);
  const count = scoped.maintenance.length;

  root.innerHTML = `<div class="maint-view">
    <div class="actions maint-toolbar">
      <button class="btn primary big" type="button" id="toggleMaintenanceForm" aria-controls="maintenancePanel"></button>
      <button class="btn big" type="button" id="quickScanBtn" title="Open the form and scan a receipt to fill it in">📷 Scan Receipt</button>
    </div>
    <section class="card maint-panel" id="maintenancePanel">
      <div class="panel-head">
        <h3 id="maintenanceFormTitle"></h3>
        <button class="btn" type="button" id="closeMaintenanceForm" aria-label="Close the maintenance form" title="Close">✕</button>
      </div>
      ${formHtml(vehicle, editing || {})}
    </section>
    <section class="card">
      <div class="history-head"><h3>Maintenance History</h3>${count ? `<span class="muted small">${count} entr${count === 1 ? "y" : "ies"} · ${money(spent)} paid</span>` : ""}</div>
      <input id="maintenanceSearch" class="input" type="search" placeholder="Search service, provider, notes, receipt text..." aria-label="Search maintenance history">
      <div id="maintenanceList" style="margin-top:12px"></div>
    </section>
  </div>`;
  renderList(root, scoped.maintenance);
  root.querySelector("#maintenanceSearch").addEventListener("input", e => {
    const q = e.target.value.trim().toLowerCase();
    renderList(root, scoped.maintenance.filter(m => `${m.title} ${m.category} ${m.provider} ${m.notes} ${attachedDocs(m).map(d => `${d.title} ${d.ocrText || ""}`).join(" ")}`.toLowerCase().includes(q)), q);
  });
  root.querySelector("#toggleMaintenanceForm").addEventListener("click", () => {
    if (panel.open) closePanel(root); else openPanel(root);
  });
  root.querySelector("#closeMaintenanceForm").addEventListener("click", () => closePanel(root));
  root.querySelector("#quickScanBtn").addEventListener("click", () => {
    if (!panel.open && !openPanel(root)) return;
    root.querySelector("#scanFillBtn").click();
  });
  bindForm(root, vehicle);
  syncPanel(root);
}

/* Unsaved work in the form: typed fields or scans/files not yet saved. */
function formHasChanges() {
  return state.formDirty || draft.newDocs.length > 0;
}

/* Reflects `panel` on screen: expanded/collapsed, title, toggle button. */
function syncPanel(root) {
  const section = root.querySelector("#maintenancePanel");
  const toggle = root.querySelector("#toggleMaintenanceForm");
  section.classList.toggle("hidden", !panel.open);
  root.querySelector("#maintenanceFormTitle").textContent = panel.editId ? "Edit Maintenance" : "Log Maintenance";
  toggle.setAttribute("aria-expanded", String(panel.open));
  toggle.innerHTML = `<span class="toggle-icon" aria-hidden="true">${panel.open ? "−" : "＋"}</span> Add Maintenance`;
}

/* Expands the panel with a blank form, or with a saved entry to edit. Returns
 * false if the user chose to keep unsaved work that would have been replaced. */
function openPanel(root, entryId = null) {
  const switching = panel.open && panel.editId !== entryId;
  if (switching && formHasChanges() && !confirm("Discard the unsaved changes in the form?")) return false;
  if (!panel.open || switching) mountForm(root, entryId ? state.db.maintenance.find(m => m.id === entryId) : null);
  panel = { open: true, editId: entryId };
  syncPanel(root);
  root.querySelector("#maintenancePanel").scrollIntoView({ behavior: "smooth", block: "start" });
  return true;
}

/* Collapses the panel and resets the form, asking first if anything is unsaved. */
function closePanel(root, { force = false } = {}) {
  if (!force && formHasChanges() && !confirm("Discard the unsaved changes in the form?")) return;
  panel = { open: false, editId: null };
  mountForm(root, null);
  syncPanel(root);
}

/* Replaces the form with a fresh one (blank, or filled from `entry`). */
function mountForm(root, entry) {
  const vehicle = selectedVehicle();
  root.querySelector("#maintenanceForm").outerHTML = formHtml(vehicle, entry || {});
  state.formDirty = false;
  bindForm(root, vehicle);
}

function attachedDocs(entry) {
  const ids = entry?.documentIds || [];
  return state.db.documents.filter(d => ids.includes(d.id));
}

function formHtml(vehicle, entry = {}) {
  const editing = Boolean(entry.id);
  const mileageVal = entry.mileage ?? vehicle?.currentMileage ?? "";
  draft = { keepIds: attachedDocs(entry).map(d => d.id), newDocs: [], touched: new Set() };
  return `<form id="maintenanceForm" class="form">
    <input type="hidden" name="id" value="${escapeHtml(entry.id || "")}">
    <button class="btn scan-fill" type="button" id="scanFillBtn">📷 Scan a receipt to fill this in</button>
    <div id="scanDraftNote" aria-live="polite"></div>
    <div class="form-row"><label><span class="field-label">Date</span><input class="input" name="date" type="date" value="${escapeHtml(entry.date || todayIso())}"></label><label><span class="field-label">Mileage</span><input class="input" name="mileage" type="number" value="${escapeHtml(mileageVal)}"></label></div>
    <label><span class="field-label">Category</span><input class="input" name="category" placeholder="Oil Change, Tires, Brakes" value="${escapeHtml(entry.category || "")}"></label>
    <label><span class="field-label">Service title</span><input class="input" name="title" placeholder="Synthetic oil and filter" value="${escapeHtml(entry.title || "")}"></label>
    <label><span class="field-label">Provider</span><input class="input" name="provider" placeholder="Shop, dealer, self" value="${escapeHtml(entry.provider || "")}"></label>
    <div class="form-row"><label><span class="field-label">Amount paid (out of pocket)</span><input class="input" name="cost" type="number" step="0.01" placeholder="0.00" value="${escapeHtml(entry.cost ?? "")}"></label><label><span class="field-label">Total cost if paid in full</span><input class="input" name="totalCost" type="number" step="0.01" placeholder="Optional — full price" value="${escapeHtml(entry.totalCost ?? "")}"></label></div>
    <label><span class="field-label">Covered by (insurance, warranty, etc.)</span><input class="input" name="coveredBy" placeholder="e.g. Insurance — $500 deductible" value="${escapeHtml(entry.coveredBy || "")}"></label>
    <div class="form-row"><label><span class="field-label">Next due mileage</span><input class="input" name="nextDueMileage" type="number" value="${escapeHtml(entry.nextDueMileage ?? "")}"></label><label><span class="field-label">Next due date</span><input class="input" name="nextDueDate" type="date" value="${escapeHtml(entry.nextDueDate || "")}"></label></div>
    <label><span class="field-label">Notes</span><textarea name="notes" placeholder="Parts used, warranty info, observations...">${escapeHtml(entry.notes || "")}</textarea></label>
    <div class="attach-box">
      <span class="field-label">Receipts &amp; documents</span>
      <div id="attachList" class="attach-list"></div>
      <div class="actions">
        <button class="btn" type="button" id="scanDocBtn">📷 Scan Document</button>
        <button class="btn" type="button" id="attachFileBtn">📎 Attach File</button>
        <input type="file" id="attachFileInput" accept="image/*,.pdf,application/pdf" multiple hidden>
      </div>
    </div>
    <div class="actions"><button class="btn primary" type="submit">${editing ? "Update Maintenance" : "Save Maintenance"}</button><button class="btn" type="button" id="cancelMaintenanceEdit">${editing ? "Cancel" : "Clear"}</button></div>
  </form>`;
}

function renderAttachments(root) {
  const list = root.querySelector("#attachList");
  const saved = state.db.documents.filter(d => draft.keepIds.includes(d.id));
  const items = [
    ...saved.map(d => ({ doc: d, key: `saved:${d.id}` })),
    ...draft.newDocs.map((d, i) => ({ doc: d, key: `new:${i}`, pending: true })),
  ];
  list.innerHTML = items.length
    ? items.map(({ doc, key, pending }) => attachChip(doc, `<button class="btn danger tiny" type="button" data-remove="${key}" aria-label="Remove ${escapeHtml(doc.title)}">✕</button>`, pending, key)).join("")
    : `<p class="muted small" style="margin:0">Nothing attached yet. Scan the receipt or work order with your phone camera.</p>`;
  list.querySelectorAll("[data-view]").forEach(el => el.addEventListener("click", () => {
    const [kind, ref] = el.dataset.view.split(":");
    viewDocument(kind === "new" ? draft.newDocs[Number(ref)] : state.db.documents.find(d => d.id === ref));
  }));
  list.querySelectorAll("[data-remove]").forEach(btn => btn.addEventListener("click", () => {
    const [kind, ref] = btn.dataset.remove.split(":");
    if (kind === "new") draft.newDocs.splice(Number(ref), 1);
    else if (confirm("Remove this document? It will be deleted when you save the entry.")) draft.keepIds = draft.keepIds.filter(id => id !== ref);
    state.formDirty = true;
    renderAttachments(root);
  }));
}

/* Shared chip markup: thumbnail + title, click to open. */
export function attachChip(doc, extra = "", pending = false, viewKey = `saved:${doc.id}`) {
  const thumb = doc.thumbUrl || (doc.mimeType?.startsWith("image/") ? doc.dataUrl : "");
  const icon = doc.mimeType === "application/pdf" ? "PDF" : "FILE";
  return `<div class="attach-chip${pending ? " pending" : ""}">
    <button type="button" class="attach-open" data-view="${escapeHtml(viewKey)}" title="Open ${escapeHtml(doc.title)}">
      ${thumb ? `<img src="${escapeHtml(thumb)}" alt="">` : `<span class="attach-icon">${icon}</span>`}
      <span class="attach-meta"><strong>${escapeHtml(doc.title)}</strong><span class="muted small">${escapeHtml(doc.kind || "Document")}${doc.pageCount > 1 ? ` · ${doc.pageCount} pages` : ""} · ${formatBytes(doc.size)}${pending ? " · unsaved" : ""}</span></span>
    </button>${extra}
  </div>`;
}

function bindForm(root, vehicle) {
  const form = root.querySelector("#maintenanceForm");
  renderAttachments(root);

  // Typing in a field makes it the user's: later scans leave it alone.
  form.addEventListener("input", (event) => {
    if (!event.target.name) return;
    draft.touched.add(event.target.name);
    event.target.classList.remove("autofilled");
  });

  const scan = async () => {
    const wasDirty = state.formDirty;
    state.formDirty = true; // keep a background sync from re-rendering mid-scan
    const f = form.elements;
    const title = f.title.value ? `${f.title.value} receipt` : f.category.value ? `${f.category.value} receipt` : "";
    const scanned = await openScanner({ title, kind: "Receipt", autofill: true });
    if (!scanned) { state.formDirty = wasDirty; return; } // cancelled: nothing new to lose
    const { extracted, ...doc } = scanned;
    draft.newDocs.push(doc);
    renderAttachments(root);
    applyScanDraft(root, form, extracted || {});
  };
  root.querySelector("#scanDocBtn").addEventListener("click", scan);
  root.querySelector("#scanFillBtn").addEventListener("click", scan);
  const fileInput = root.querySelector("#attachFileInput");
  root.querySelector("#attachFileBtn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files);
    fileInput.value = "";
    for (const file of files) {
      try {
        const att = await fileToAttachment(file);
        draft.newDocs.push({ ...att, title: file.name.replace(/\.[^.]+$/, ""), kind: file.type === "application/pdf" ? "Invoice" : "Receipt" });
        state.formDirty = true;
      } catch (err) {
        alert(`Could not attach ${file.name}: ${err.message || err}`);
      }
    }
    renderAttachments(root);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const existing = data.id ? state.db.maintenance.find(m => m.id === data.id) : null;
    const targetVehicleId = existing ? existing.vehicleId : vehicle?.id;
    if (!targetVehicleId) return alert("Add a vehicle first.");

    const entryId = existing ? existing.id : uid("mnt");
    const date = data.date || todayIso();
    const newDocs = draft.newDocs.map(d => ({
      id: uid("doc"), vehicleId: targetVehicleId, maintenanceId: entryId, date,
      title: d.title || "Document", kind: d.kind || "Receipt", fileName: d.fileName, mimeType: d.mimeType,
      size: d.size, dataUrl: d.dataUrl, thumbUrl: d.thumbUrl || "", pageCount: d.pageCount || 1,
      ocrText: d.ocrText || "", notes: "", createdAt: new Date().toISOString()
    }));
    const removedIds = (existing?.documentIds || []).filter(id => !draft.keepIds.includes(id));

    const entry = {
      id: entryId,
      vehicleId: targetVehicleId,
      date,
      mileage: Number(data.mileage || vehicle?.currentMileage || 0),
      category: data.category || "General Service",
      title: data.title || "Maintenance entry",
      provider: data.provider || "",
      cost: Number(data.cost || 0),
      totalCost: data.totalCost ? Number(data.totalCost) : "",
      coveredBy: data.coveredBy || "",
      notes: data.notes || "",
      nextDueMileage: data.nextDueMileage ? Number(data.nextDueMileage) : "",
      nextDueDate: data.nextDueDate || "",
      documentIds: [...draft.keepIds, ...newDocs.map(d => d.id)],
      createdAt: existing?.createdAt || new Date().toISOString()
    };

    const maintenance = existing
      ? state.db.maintenance.map(m => m.id === entry.id ? entry : m)
      : [...state.db.maintenance, entry];
    const vehicles = state.db.vehicles.map(v => v.id === targetVehicleId
      ? { ...v, currentMileage: Math.max(Number(v.currentMileage || 0), entry.mileage) } : v);
    const documents = [...state.db.documents.filter(d => !removedIds.includes(d.id)), ...newDocs];

    // Only auto-create a follow-up reminder for brand-new entries, never on edit.
    const reminders = [...state.db.reminders];
    if (!existing && (entry.nextDueMileage || entry.nextDueDate)) {
      reminders.push({ id: uid("rem"), vehicleId: targetVehicleId, title: `Follow up: ${entry.category}`, type: entry.nextDueMileage && entry.nextDueDate ? "Both" : entry.nextDueMileage ? "Mileage" : "Date", dueMileage: entry.nextDueMileage, dueDate: entry.nextDueDate, repeatMiles: "", repeatMonths: "", status: "Open", notes: `Created from maintenance entry: ${entry.title}`, createdAt: new Date().toISOString() });
    }

    panel = { open: false, editId: null }; // saved: collapse back to the button
    commit({ ...state.db, vehicles, maintenance, reminders, documents });
  });

  // Editing: Cancel closes the panel. New entry: Clear empties the form but keeps it open.
  root.querySelector("#cancelMaintenanceEdit").addEventListener("click", () => {
    if (form.elements.id.value) closePanel(root, { force: true });
    else mountForm(root, null);
  });
}

/* Pre-fills the form from what was read on a scanned document. Only fields the
 * user hasn't set are filled (and, when editing a saved entry, only empty ones),
 * each is highlighted, and a note lists what to check with an Undo. */
function applyScanDraft(root, form, fields) {
  const note = root.querySelector("#scanDraftNote");
  const editing = Boolean(form.elements.id.value);
  const previous = {};
  for (const name of SCAN_FIELDS) {
    const input = form.elements[name];
    const value = fields[name];
    if (value == null || value === "" || draft.touched.has(name)) continue;
    if (editing && input.value !== "") continue;
    previous[name] = input.value;
    input.value = name === "cost" ? Number(value).toFixed(2) : value;
    input.classList.add("autofilled");
    if (input.tagName === "TEXTAREA") input.rows = Math.min(14, String(value).split("\n").length + 1);
    draft.touched.add(name);
  }
  const filled = describeDraft(Object.fromEntries(Object.keys(previous).map(k => [k, fields[k]])));
  if (!filled.length) {
    note.innerHTML = Object.keys(fields).length
      ? `<div class="scan-note">The scan is attached. Nothing was filled in because the fields it matched already have values.</div>`
      : `<div class="scan-note">The scan is attached, but its details couldn't be read — fill in the form by hand.</div>`;
    return;
  }
  const missing = describeDraft({ date: 1, cost: 1, mileage: 1, provider: 1, title: 1 })
    .filter(label => !describeDraft(fields).includes(label));
  note.innerHTML = `<div class="scan-note"><div><strong>Drafted from the scan:</strong> ${filled.map(escapeHtml).join(", ")}. Check the highlighted fields before saving.${missing.length ? `<br><span class="muted">Not found on the document: ${missing.map(escapeHtml).join(", ")}.</span>` : ""}</div><button class="btn tiny" type="button" id="undoScanDraft">Undo</button></div>`;
  note.querySelector("#undoScanDraft").addEventListener("click", () => {
    for (const [name, value] of Object.entries(previous)) {
      const input = form.elements[name];
      if (!input.classList.contains("autofilled")) continue; // edited since — keep the user's value
      input.value = value;
      input.classList.remove("autofilled");
      draft.touched.delete(name);
    }
    note.innerHTML = "";
  });
}

function deleteMaintenance(id) {
  const entry = state.db.maintenance.find(m => m.id === id);
  if (!entry) return;
  const docs = attachedDocs(entry);
  const msg = docs.length
    ? `Delete this maintenance entry and its ${docs.length} attached document${docs.length === 1 ? "" : "s"}?`
    : "Delete this maintenance entry?";
  if (!confirm(msg + (formHasChanges() ? "\n\nThe unsaved changes in the open form will be cleared." : ""))) return;
  const docIds = docs.map(d => d.id);
  commit({
    ...state.db,
    maintenance: state.db.maintenance.filter(x => x.id !== id),
    documents: state.db.documents.filter(d => !docIds.includes(d.id)),
  });
}

function costCell(m) {
  const paid = Number(m.cost || 0);
  const hasTotal = m.totalCost !== "" && m.totalCost != null;
  const total = hasTotal ? Number(m.totalCost) : null;
  let extra = "";
  if (total != null && total > paid) {
    const covered = total - paid;
    extra = `<div class="small muted">Total ${money(total)} · covered ${money(covered)}${m.coveredBy ? " · " + escapeHtml(m.coveredBy) : ""}</div>`;
  } else if (m.coveredBy) {
    extra = `<div class="small muted">${escapeHtml(m.coveredBy)}</div>`;
  }
  return `<strong>${money(paid)}</strong>${extra}`;
}

function renderList(root, records, query = "") {
  const list = root.querySelector("#maintenanceList");
  // Newest first; same-day entries by when they were logged.
  const sorted = records.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!sorted.length) {
    list.innerHTML = `<div class="empty-state">${query ? "No entries match your search." : "No maintenance records yet. Tap <strong>Add Maintenance</strong> to log one."}</div>`;
    return;
  }
  list.innerHTML = sorted.map(m => {
    const docs = attachedDocs(m);
    const nextDue = [m.nextDueMileage ? `${Number(m.nextDueMileage).toLocaleString()} miles` : "", m.nextDueDate ? dateLabel(m.nextDueDate) : ""].filter(Boolean).join(" · ");
    return `<div class="record"><div class="record-head"><div><h4>${escapeHtml(m.category)}: ${escapeHtml(m.title)}</h4><p class="muted small">${dateLabel(m.date)} · ${Number(m.mileage || 0).toLocaleString()} miles · ${escapeHtml(m.provider || "No provider")}</p><p class="small record-notes">${escapeHtml(m.notes || "")}</p>${nextDue ? `<p class="small muted">Next due: ${nextDue}</p>` : ""}</div><div style="text-align:right">${costCell(m)}<div class="actions" style="margin-top:8px;justify-content:flex-end"><button class="btn" data-edit="${escapeHtml(m.id)}">Edit</button><button class="btn danger" data-delete="${escapeHtml(m.id)}">Delete</button></div></div></div>${docs.length ? `<div class="attach-list compact">${docs.map(d => attachChip(d)).join("")}</div>` : ""}</div>`;
  }).join("");
  list.querySelectorAll("[data-edit]").forEach(btn => btn.addEventListener("click", () => openPanel(root, btn.dataset.edit)));
  list.querySelectorAll("[data-delete]").forEach(btn => btn.addEventListener("click", () => deleteMaintenance(btn.dataset.delete)));
  list.querySelectorAll("[data-view]").forEach(el => el.addEventListener("click", () => viewDocument(state.db.documents.find(d => `saved:${d.id}` === el.dataset.view))));
}
