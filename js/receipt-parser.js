/* Turns the text read from a receipt, invoice or work order into draft
 * maintenance fields. Everything here is a best guess from pattern matching —
 * the form shows what was filled so the user can check it before saving.
 * Pure functions, no DOM, so it can be tested on its own. */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/* Ordered by how much each one usually defines the visit. */
const SERVICES = [
  { category: "Oil Change", label: "Oil change", re: /oil\s*(and|&|\+)?\s*filter|oil change|lube|synthetic|motor oil|engine oil|\b[05]w-?\d{2}\b/ },
  { category: "Brakes", label: "Brake pads", re: /brake pads?|pads? (and|&) rotors?/ },
  { category: "Brakes", label: "Brake rotors", re: /rotors?\b/ },
  { category: "Brakes", label: "Brake fluid", re: /brake fluid/ },
  { category: "Brakes", label: "Brake service", re: /brake (service|job|repair|inspection)|brakes\b/ },
  { category: "Tires", label: "New tires", re: /new tires?|tire (install|mount|replace)|mount (and|&) balance|\b[12]\d{2}\/\d{2}\s?z?r\s?\d{2}\b/ },
  { category: "Tires", label: "Tire rotation", re: /tire rotat|rotate tires?|rotation/ },
  { category: "Tires", label: "Tire repair", re: /flat repair|tire repair|tire (patch|plug)/ },
  { category: "Alignment", label: "Wheel alignment", re: /alignment/ },
  { category: "Battery", label: "Battery", re: /battery/ },
  { category: "Transmission", label: "Transmission service", re: /transmission|trans\.? fluid|\batf\b/ },
  { category: "Cooling System", label: "Coolant service", re: /coolant|antifreeze|radiator|thermostat|water pump/ },
  { category: "Filters", label: "Engine air filter", re: /engine air filter|air filter/ },
  { category: "Filters", label: "Cabin air filter", re: /cabin (air )?filter/ },
  { category: "Tune-Up", label: "Spark plugs", re: /spark plugs?/ },
  { category: "Belts & Hoses", label: "Belt replacement", re: /serpentine|drive belt|timing belt/ },
  { category: "Suspension", label: "Suspension repair", re: /struts?\b|shocks?\b|control arm|ball joint|tie rod|sway bar/ },
  { category: "Exhaust", label: "Exhaust repair", re: /muffler|exhaust|catalytic/ },
  { category: "A/C", label: "A/C service", re: /a\/c\b|air condition|refrigerant/ },
  { category: "Wipers", label: "Wiper blades", re: /wipers?\b/ },
  { category: "Diagnostics", label: "Diagnostic", re: /diagnos|check engine/ },
  { category: "Inspection", label: "Inspection", re: /state inspection|safety inspection|emissions? (test|inspection)|smog/ },
];

const NOT_A_PROVIDER = /invoice|receipt|work order|repair order|estimate|statement|customer|copy|date|page\b|thank|welcome|www\.|\.com|@|\btel\b|phone|fax|cashier|order\b|store #|sold to|bill to|vehicle|vin\b/i;
const ADDRESS = /^\d+\s+\S+|\b(st|street|ave|avenue|rd|road|blvd|suite|ste|hwy|highway|dr|drive|ln|lane)\b\.?(\s|,|$)|\b[A-Z]{2}\s+\d{5}\b/i;
const TOTAL_STRONG = /grand total|total due|amount due|balance due|total amount|invoice total|amount paid|total paid|pay this amount|please pay|total charges?|total sale/;
const TOTAL_PARTIAL = /sub\s*-?\s*total|total (parts|labou?r|tax|savings|discount|fees|supplies|sublet|misc|items)|(parts|labou?r|tax|savings|discount|sublet) total/;
const NOT_AN_ITEM = /total|tax\b|balance (due|forward)|amount|^change\b|change due|cash|tender|visa|mastercard|amex|discover|debit|credit|card\b|payment|paid|deposit|auth|approval/;
const PAYMENT = /cash|tender|change|visa|mastercard|amex|debit|credit|card\b|payment|deposit/;
const MONEY = /(^|[^\d.,])\$?\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?!\d)/g;

export function parseReceipt(rawText, { today = new Date() } = {}) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map(l => l.replace(/[|]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const out = {};
  if (!lines.length) return out;

  const date = findDate(lines, today);
  if (date.service) out.date = date.service;
  if (date.nextDue) out.nextDueDate = date.nextDue;

  const total = findTotal(lines);
  if (total != null) out.cost = total;

  const miles = findMileage(lines);
  if (miles.mileage) out.mileage = miles.mileage;
  if (miles.nextDue && (!miles.mileage || miles.nextDue > miles.mileage)) out.nextDueMileage = miles.nextDue;

  const provider = findProvider(lines);
  if (provider) out.provider = provider;

  const services = findServices(lines);
  if (services.length) {
    out.category = services[0].category;
    const labels = services.slice(0, 4).map(s => s.label);
    out.title = labels.map((l, i) => i ? l.toLowerCase() : l).join(", ");
  }

  const notes = buildNotes(lines);
  if (notes) out.notes = notes;
  return out;
}

/* ---------- money ---------- */

function amountsIn(line) {
  const found = [];
  MONEY.lastIndex = 0;
  let m;
  while ((m = MONEY.exec(line))) found.push(Number(`${m[2].replace(/,/g, "")}.${m[3]}`));
  return found;
}

function findTotal(lines) {
  let best = null;
  lines.forEach((line, i) => {
    const lower = line.toLowerCase();
    let score = 0;
    if (TOTAL_STRONG.test(lower)) score = 5;
    else if (/\btotal\b/.test(lower) && !TOTAL_PARTIAL.test(lower)) score = 3;
    if (!score) return;
    let amounts = amountsIn(line);
    // Label and amount are sometimes read as separate lines.
    if (!amounts.length && lines[i + 1] && /^\$?\s?[\d,]+\.\d{2}$/.test(lines[i + 1])) amounts = amountsIn(lines[i + 1]);
    const amount = amounts.at(-1);
    if (!amount) return; // also skips "Balance due 0.00" on a paid invoice
    if (!best || score >= best.score) best = { score, amount };
  });
  if (best) return best.amount;

  // No total label was readable: fall back to the largest non-payment amount.
  const rest = lines.filter(l => !PAYMENT.test(l.toLowerCase())).flatMap(amountsIn);
  return rest.length ? Math.max(...rest) : null;
}

/* ---------- dates ---------- */

function isoDate(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (y < 100) y += 2000;
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return { iso: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, date };
}

function datesIn(line) {
  const found = [];
  let m;
  const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g;
  while ((m = iso.exec(line))) found.push(isoDate(m[1], m[2], m[3]));
  const numeric = /(^|[^\d])(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})(?!\d)/g; // US order: month/day/year
  while ((m = numeric.exec(line))) found.push(isoDate(m[4], m[2], m[3]));
  const lower = line.toLowerCase();
  const named = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;
  while ((m = named.exec(lower))) found.push(isoDate(m[3], MONTHS.indexOf(m[1]) + 1, m[2]));
  const dayFirst = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b/g;
  while ((m = dayFirst.exec(lower))) found.push(isoDate(m[3], MONTHS.indexOf(m[2]) + 1, m[1]));
  return found.filter(Boolean);
}

function findDate(lines, today) {
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 23, 59, 59);
  const oldest = new Date(today.getFullYear() - 25, 0, 1);
  let service = null, nextDue = null;
  lines.forEach(line => {
    const lower = line.toLowerCase();
    for (const d of datesIn(line)) {
      const future = d.date > tomorrow;
      if (future) {
        if (!nextDue && /next|service due|due for service|return (on|by)/.test(lower)) nextDue = d.iso;
        continue; // a service can't have happened in the future
      }
      if (d.date < oldest) continue;
      let score = 1;
      if (/date|invoice|service|completed|printed|opened|closed|time in/.test(lower)) score += 2;
      if (/next|due|exp|warranty|valid|until|appointment|appt|birth|built|mfg|since/.test(lower)) score -= 3;
      if (!service || score > service.score) service = { iso: d.iso, score };
    }
  });
  return { service: service && service.score > -2 ? service.iso : null, nextDue };
}

/* ---------- mileage ---------- */

function findMileage(lines) {
  // Thousands may be split by a comma, or by a period/space when the comma was misread.
  const num = "(\\d{1,3}(?:[,. ]\\d{3})+|\\d{3,7})";
  // "mil?e?age" also accepts common misreads (milage, mieage). No bare "mi" label
  // here: it would read the state + ZIP in "Ann Arbor, MI 48103" as mileage.
  const labelFirst = new RegExp(`(odometer|odo|mil?e?age|miles)\\.?\\s*(in|out)?\\s*[:#.\\-]*\\s*${num}(?![\\d.])`, "i");
  const numberFirst = new RegExp(`(^|[^\\d.$])${num}\\s*(miles|mi)\\b`, "i");
  let mileage = null;
  const nextCandidates = [];
  lines.forEach(line => {
    const lower = line.toLowerCase();
    // "12 months / 12,000 miles", "replace within 5,000 miles" are not odometer readings
    if (/warranty|guarantee|month|every|interval|within/.test(lower)) return;
    // A line can hold both: "Mileage: 61,402  Next service: 66,402"
    const nextMatch = lower.match(new RegExp(`(next|due|return at)[^\\d]{0,30}${num}(?![\\d./])`));
    if (nextMatch && toMiles(nextMatch[2])) nextCandidates.push(toMiles(nextMatch[2]));

    const a = line.match(labelFirst);
    const b = line.match(numberFirst);
    const value = a ? toMiles(a[3]) : b ? toMiles(b[2]) : null;
    if (!value) return;
    // Only a "next"/"due" that comes before the number makes it a due mileage.
    const beforeValue = lower.slice(0, lower.indexOf((a ? a[3] : b[2]).toLowerCase()));
    if (/next|due|recommend|return at/.test(beforeValue)) { nextCandidates.push(value); return; }
    let score = 1;
    if (a) score += /odo/i.test(a[1]) ? 2 : 1;
    if (a && /in/i.test(a[2] || "")) score += 1;
    if (a && /out/i.test(a[2] || "")) score -= 0.5;
    if (!mileage || score > mileage.score) mileage = { value, score };
  });
  // The next service is the nearest reading beyond the current odometer.
  const current = mileage?.value || 0;
  const nextDue = nextCandidates.filter(n => n > current).sort((x, y) => x - y)[0] || null;
  return { mileage: mileage?.value || null, nextDue };
}

function toMiles(text) {
  const n = Number(String(text).replace(/[,. ]/g, ""));
  return n >= 100 && n <= 999999 ? n : null;
}

/* ---------- provider ---------- */

function findProvider(lines) {
  for (const line of lines.slice(0, 8)) {
    const letters = (line.match(/[a-z]/gi) || []).length;
    if (letters < 4 || letters / line.length < 0.6) continue;
    if (NOT_A_PROVIDER.test(line) || ADDRESS.test(line)) continue;
    if (amountsIn(line).length) continue;
    let name = line.replace(/^[^a-z0-9]+|[^a-z0-9.)]+$/gi, "").slice(0, 60);
    if (name === name.toUpperCase()) name = name.toLowerCase().replace(/(^|[\s\-&/])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\b([A-Z])'([a-z])/g, (_, a, b) => `${a}'${b.toUpperCase()}`);
    return name;
  }
  return null;
}

/* ---------- services ---------- */

function findServices(lines) {
  const text = lines.join("\n").toLowerCase();
  const withoutCabin = text.replace(/cabin air filter/g, "cabin filter");
  const found = [];
  for (const s of SERVICES) {
    if (!s.re.test(s.label === "Engine air filter" ? withoutCabin : text)) continue;
    // "Brake service" adds nothing once pads/rotors/fluid are listed.
    if (s.label === "Brake service" && found.some(f => f.category === "Brakes")) continue;
    found.push(s);
  }
  return found;
}

/* ---------- notes ---------- */

function buildNotes(lines) {
  const parts = [];
  const text = lines.join("\n");
  const inv = text.match(/\b(invoice|inv|repair order|work order|ro|receipt|ticket)\b\.?\s*(?:no\.?|number|num)?\s*[#:]*\s*([A-Z]{0,3}-?\d[\dA-Z-]{2,})/i);
  if (inv) parts.push(`${/order|ro/i.test(inv[1]) ? "Work order" : "Invoice"} #${inv[2]}`);

  const items = [];
  for (const line of lines) {
    const amounts = amountsIn(line);
    if (!amounts.length || NOT_AN_ITEM.test(line.toLowerCase())) continue;
    const desc = line.slice(0, line.search(/\$?\s?[\d,]+\.\d{2}/)).replace(/[\s.:\-_$]+$/, "").trim();
    if ((desc.match(/[a-z]/gi) || []).length < 3) continue;
    const credit = /-\s?\$?\s?[\d,]+\.\d{2}\s*$/.test(line) ? "-" : "";
    items.push(`- ${desc} — ${credit}$${amounts.at(-1).toFixed(2)}`);
    if (items.length === 15) break;
  }
  if (items.length) parts.push(`Items:\n${items.join("\n")}`);

  const advice = lines
    .filter(l => /recommend|advis|suggest|needs? (attention|replac)|worn|leak|measured|remaining|\d\/32/i.test(l))
    .slice(0, 4)
    .map(l => `- ${l.slice(0, 160)}`);
  if (advice.length) parts.push(`Shop notes:\n${advice.join("\n")}`);
  return parts.join("\n");
}

/* Human-readable summary of what was found, for the scanner and the form. */
export function describeDraft(fields) {
  const labels = {
    date: "Date", cost: "Amount paid", mileage: "Mileage", provider: "Provider", category: "Category",
    title: "Service title", nextDueMileage: "Next due mileage", nextDueDate: "Next due date", notes: "Notes",
  };
  return Object.keys(labels).filter(k => fields?.[k] != null && fields[k] !== "").map(k => labels[k]);
}
