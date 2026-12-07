// Silong Café kitchen dashboard. Reads/updates orders in MySQL through the Node API.
const API = "/api/admin/orders";
const $ = (id) => document.getElementById(id);
const peso = (n) => "₱" + n.toLocaleString();
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const COLS = [
  ["new", "New orders"],
  ["preparing", "Brewing"],
  ["ready", "Ready"],
  ["done", "Finished"],
  ["cancelled", "Cancelled"],
];
const NEXT = {
  new: ["preparing", "Start brewing"],
  preparing: ["ready", "Mark ready"],
  ready: ["done", "Served"],
};
const ICON = { "Dine-in": "🪑", Takeout: "🥤", Pickup: "🛍" };

let data = [],
  seen = null,
  sound = true,
  showDone = false,
  demo = false,
  dragging = false,
  ctx;
let typeFilter = "",
  query = "";
const fresh = new Set();
let reportData = null;
let calendarMonth = null;
let activeSalesFilter = { type: "today", from: null, to: null };
let auditRange = { from: manilaDate(), to: manilaDate(), preset:"today" };
let auditCalendarMonth = null;
let loadInFlight = null;

/* ---------- helpers ---------- */
function beep() {
  if (!sound) return;
  try {
    ctx = ctx || new AudioContext();
    [880, 1175].forEach((f, i) => {
      const o = ctx.createOscillator(),
        g = ctx.createGain(),
        t = ctx.currentTime + i * 0.18;
      o.frequency.value = f;
      o.connect(g);
      g.connect(ctx.destination);
      g.gain.setValueAtTime(0.2, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
      o.start(t);
      o.stop(t + 0.3);
    });
  } catch (e) {}
}
function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  $("toasts").appendChild(t);
  setTimeout(() => t.remove(), 5000);
}
const mins = (o) =>
  Math.max(0, Math.floor((Date.now() - new Date(o.created_at)) / 60000));
function age(o) {
  if (!NEXT[o.status]) return "";
  const m = mins(o),
    cls = m >= 10 ? "late" : m >= 5 ? "warn" : "";
  return `<span class="age ${cls}" title="Time since ordered">⏱ ${m < 1 ? "just now" : m + " min"}</span>`;
}
const match = (o) =>
  (!typeFilter || o.type === typeFilter) &&
  (!query ||
    [o.order_no, o.customer, o.phone, ...o.items.map((i) => i.name)]
      .join(" ")
      .toLowerCase()
      .includes(query));

/* ---------- render ---------- */
function card(o) {
  const n = NEXT[o.status];
  const payment = o.payment_method || "Cash";
  const receipt =
    payment !== "Cash" && o.receipt_url
      ? `<button class="receipt-badge" type="button" data-receipt="${esc(o.receipt_url)}">View Receipt</button>`
      : "";
  return `<article class="order ${fresh.has(o.id) ? "fresh" : ""}" draggable="true" data-open="${o.id}" style="--c:var(--${o.status === "new" ? "rust" : o.status === "preparing" ? "gold" : o.status === "ready" ? "ok" : o.status === "done" ? "line" : "late"})">
    <div class="hd"><span class="no">#${esc(o.order_no)}</span>${age(o)}</div>
    <div class="meta"><b>${esc(o.customer)}</b>${o.phone ? " · " + esc(o.phone) : ""}<br><span class="tag">${ICON[o.type] || ""} ${esc(o.type)}${o.table_no ? " · Table " + esc(o.table_no) : ""}</span><br><span class="payment-tag">${esc(payment)}${o.payment_provider ? " (" + esc(o.payment_provider) + ")" : ""}${o.reference_number ? " · Ref: " + esc(o.reference_number) : ""}</span></div>
    <ul>${o.items.map((i) => `<li><b>${i.qty}×</b> ${esc(i.name)} <small>${esc(i.variant)}${i.addons ? " + " + esc(i.addons) : ""}</small></li>`).join("")}</ul>
    ${o.notes ? `<div class="notes">📝 ${esc(o.notes)}</div>` : ""}
    <div class="total"><span>Total</span><span>${peso(o.total)}</span></div>
    ${n ? `<div class="acts"><button class="btn" data-id="${o.id}" data-s="${n[0]}">${n[1]}</button><button class="btn ghost" data-id="${o.id}" data-s="cancelled" title="Cancel order" aria-label="Cancel order">✕</button></div>` : ""}
    ${receipt}
  </article>`;
}

function draw() {
  if (dragging) return;
  const cols = showDone ? COLS : COLS.slice(0, 3);
  $("board").innerHTML = cols
    .map(([k, label]) => {
      const list = data
        .filter((o) => o.status === k && match(o))
        .sort((a, b) =>
          ["done", "cancelled"].includes(k) ? b.id - a.id : a.id - b.id,
        );
      return `<section class="col" data-s="${k}"><h2><span class="t">${label}</span><span class="n">${list.length}</span></h2>${list.map(card).join("") || '<div class="empty">Nothing here yet</div>'}</section>`;
    })
    .join("");

  const ok = data.filter((o) => o.status !== "cancelled");
  $("s-n").textContent = ok.length;
  const nw = data.filter((o) => o.status === "new").length;
  document.title = (nw ? `(${nw}) ` : "") + "Silong Café — Kitchen";
}

/* ---------- detail dialog ---------- */
function openDetail(id) {
  const o = data.find((x) => x.id == id);
  if (!o) return;
  const d = $("detail");
  d.innerHTML = `<div class="sheet"><div class="ticket-brand" aria-label="Silong Café"><svg viewBox="0 0 100 70" width="64" height="46" fill="none" stroke="#243326" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 40 50 4l44 36"/><path d="M38 28h24v8a12 12 0 0 1-24 0zM62 30h4a4 4 0 0 1 0 9h-4M50 24c-3-4 3-6 0-10"/></svg><div><b>SILONG CAFÉ</b><small>Kanlungan mula sa pagod.</small></div></div><div class="hd"><span class="no">#${esc(o.order_no)}</span>${age(o)}</div>
    <div class="meta"><b>${esc(o.customer)}</b>${o.phone ? " · " + esc(o.phone) : ""} · ${ICON[o.type] || ""} ${esc(o.type)}${o.table_no ? " · Table " + esc(o.table_no) : ""}<br>Ordered ${new Date(o.created_at).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" })}<br><b>Payment:</b> ${esc(o.payment_method || "Cash")}${o.reference_number ? " · Ref: " + esc(o.reference_number) : ""}${o.receipt_url ? ` · <button class="receipt-link" type="button" data-detail-receipt="${esc(o.receipt_url)}">View Receipt</button>` : ""}</div>
    <ul style="list-style:none;padding:0;margin:0">${o.items.map((i) => `<li style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px dashed var(--line)"><span><b>${i.qty}×</b> ${esc(i.name)}<small style="display:block;color:#7a5c48">${esc(i.variant)}${i.addons ? " + " + esc(i.addons) : ""}</small></span><span>${peso(i.qty * i.unit_price)}</span></li>`).join("")}</ul>
    ${o.notes ? `<div class="notes">📝 ${esc(o.notes)}</div>` : ""}
    <div class="total"><span>Total</span><span>${peso(o.total)}</span></div>
    <div class="steps" role="group" aria-label="Set status">${COLS.map(([k, l]) => `<button data-set="${k}" class="${o.status === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="acts" style="margin:0"><button class="btn" data-print>🖨 Print ticket</button><button class="btn ghost" data-close>Close</button></div></div>`;
  d.onclick = (e) => {
    const receipt = e.target.closest("[data-detail-receipt]");
    if (receipt) return openReceipt(receipt.dataset.detailReceipt);
    const b = e.target.closest("button");
    if (!b) {
      if (e.target === d) d.close();
      return;
    }
    if (b.dataset.set) {
      setStatus(o.id, b.dataset.set);
      d.close();
    } else if ("print" in b.dataset) printTicket(o);
    else if ("close" in b.dataset) d.close();
  };
  d.showModal();
}
function printTicket(o) {
  const w = window.open("", "_blank", "width=360,height=620");
  if (!w) return;
  const orderedAt = new Date(o.created_at).toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const logo = `<svg viewBox="0 0 100 70" width="76" height="54" fill="none" stroke="#243326" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-label="Silong Café logo"><path d="M6 40 50 4l44 36"/><path d="M38 28h24v8a12 12 0 0 1-24 0zM62 30h4a4 4 0 0 1 0 9h-4M50 24c-3-4 3-6 0-10"/></svg>`;
  const paymentLabel = o.payment_method === "Cash"
    ? "Cash"
    : `${o.payment_method}${o.payment_provider ? ` (${o.payment_provider})` : ""}`;
  const paymentLine = o.payment_method === "Cash"
    ? "<b>Payment:</b> Cash"
    : `<b>Payment:</b> ${esc(paymentLabel)}${o.reference_number ? ` · <b>Ref #</b>${esc(o.reference_number)}` : ""}`;
  const items = o.items
    .map(
      (i) => `<tr><td class="qty">${i.qty}×</td><td><b>${esc(i.name)}</b><small>${esc(i.variant)}${i.addons ? " · " + esc(i.addons) : ""}</small></td><td class="amount">${peso(i.qty * i.unit_price)}</td></tr>`,
    )
    .join("");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Silong Receipt #${esc(o.order_no)}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f6ead6;color:#4a3022;font:14px/1.35 Georgia,serif}.receipt{width:80mm;max-width:100%;margin:0 auto;background:#fffaf0;padding:10mm 7mm}.brand{text-align:center;border-bottom:2px solid #b8863b;padding-bottom:7px}.brand h1{margin:2px 0 0;font:700 24px Cinzel,Georgia,serif;letter-spacing:.18em}.brand p{margin:1px 0;color:#b8863b;font-size:12px}.tagline{font-family:'Kaushan Script',cursive;color:#c4703d}.order-head{display:flex;justify-content:space-between;align-items:end;padding:10px 0 6px}.order-head .number{font:700 24px Cinzel,Georgia,serif;color:#243326}.meta{font-size:12px;padding-bottom:8px;border-bottom:1px dashed #dcc9a6}.meta b{color:#243326}table{width:100%;border-collapse:collapse}td{padding:7px 0;border-bottom:1px dashed #dcc9a6;vertical-align:top}td.qty{width:28px;font-weight:bold;color:#243326}td.amount{text-align:right;width:58px;white-space:nowrap;font-weight:bold}td small{display:block;color:#7a5c48;font-size:11px}.notes{margin:8px 0;padding:7px;background:#fff1d6;border-radius:6px;font-size:12px}.total{display:flex;justify-content:space-between;align-items:center;padding:9px 0;font:700 18px Cinzel,Georgia,serif;color:#243326}.payment{font-size:12px;border-top:2px solid #b8863b;padding-top:7px}.footer{text-align:center;color:#7a5c48;font-size:11px;margin-top:12px}@media print{@page{size:80mm auto;margin:0}body{background:#fff}.receipt{padding:8mm 6mm;width:80mm}}
  </style></head><body><article class="receipt"><header class="brand">${logo}<h1>SILONG</h1><p>CAFÉ</p><div class="tagline">Kanlungan mula sa pagod.</div></header><div class="order-head"><div><div>ORDER</div><div class="number">#${esc(o.order_no)}</div></div><div class="meta">${esc(orderedAt)}</div></div><div class="meta"><b>${esc(o.customer)}</b>${o.phone ? " · " + esc(o.phone) : ""}<br>${esc(o.type)}${o.table_no ? " · Table " + esc(o.table_no) : ""}</div><table>${items}</table>${o.notes ? `<div class="notes"><b>Note:</b> ${esc(o.notes)}</div>` : ""}<div class="total"><span>TOTAL</span><span>${peso(o.total)}</span></div><div class="payment">${paymentLine}</div><footer class="footer">Thank you!<br>Made with care, served from the Silong.<br><b>Order Slip · Not an Official Receipt</b></footer></article></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
}

/* ---------- data ---------- */
function detectNew() {
  const ids = data.map((o) => o.id);
  if (seen) {
    const added = data.filter((o) => !seen.has(o.id));
    if (added.length) {
      added.forEach((o) => {
        fresh.add(o.id);
        toast(`New order #${o.order_no} from ${o.customer}`);
      });
      beep();
      setTimeout(() => added.forEach((o) => fresh.delete(o.id)), 4000);
    }
  }
  seen = new Set(ids);
}
async function load() {
  if (document.visibilityState === "hidden") return;
  if (loadInFlight) return loadInFlight;
  loadInFlight = (async () => {
    if (!demo) {
      try {
        const r = await fetch(API, { credentials: "include" });
        if (r.status === 401) {
          $("mode").textContent = "Login required";
          window.location.href = "/?admin=1";
          return;
        }
        if (!r.ok) throw 0;
        data = await r.json();
        $("mode").textContent = "● Live";
      } catch (e) {
        $("mode").textContent = "○ Offline, retrying…";
        return;
      }
    }
    detectNew();
    draw();
  })();
  try {
    await loadInFlight;
  } finally {
    loadInFlight = null;
  }
}
let pendingCancelId = null;
let pendingCancelReason = "";

async function updateStatusWithRetry(id, status, cancelReason) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${API}/${id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cancelReason ? { status, cancelReason } : { status }),
      });
      if (r.status === 401) {
        window.location.href = "/?admin=1";
        return null;
      }
      if (r.ok) return r;
      if (r.status < 500 && r.status !== 429) return r;
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return null;
}

async function setStatus(id, status) {
  const o = data.find((x) => x.id == id);
  if (!o || o.status === status) return;
  if (status === "cancelled") {
    pendingCancelId = id;
    pendingCancelReason = "";
    document.querySelectorAll(".cancel-reason").forEach((b) => b.classList.remove("on"));
    $("confirmCancel").disabled = true;
    $("cancelDlg").showModal();
    return;
  }
  const prev = o.status;
  o.status = status;
  draw(); // optimistic update
  if (demo) return;
  try {
    const r = await updateStatusWithRetry(id, status);
    if (!r) {
      o.status = prev;
      draw();
      toast("Could not update the order. Check the connection.");
    } else {
      loadSales();
    }
  } catch (e) {
    o.status = prev;
    draw();
    toast("Could not update the order. Check the connection.");
  }
}

/* ---------- demo mode ---------- */
const SAMPLE = [
  [
    "Ana",
    "0917 555 0101",
    "Dine-in",
    "4",
    "Less ice please",
    [
      ["Silong Latte", "Iced", "Oat milk", 2, 199],
      ["Spanish Latte", "Hot", "", 1, 139],
    ],
  ],
  [
    "Mark",
    "",
    "Takeout",
    "",
    "",
    [["Strawberry Matcha", "Iced", "Whipped cream", 1, 179]],
  ],
  [
    "Bea",
    "0928 555 0199",
    "Pickup",
    "",
    "Pick up in 10 mins",
    [
      ["Chocolate Java Chip", "Milk base", "", 2, 159],
      ["Honey Peach Soda", "Iced", "", 1, 99],
    ],
  ],
  [
    "Joel",
    "",
    "Dine-in",
    "2",
    "",
    [
      ["Americano", "Iced", "Extra espresso shot", 2, 139],
      ["Yakap (Biscoff Latte)", "Iced", "", 1, 179],
    ],
  ],
];
let demoId = 0;
function addDemo(i = Math.floor(Math.random() * SAMPLE.length), ago = 0) {
  const [customer, phone, type, table_no, notes, items] = SAMPLE[i],
    id = ++demoId;
  data.push({
    id,
    order_no: String(id).padStart(3, "0"),
    customer,
    phone,
    type,
    table_no,
    notes,
    status: "new",
    created_at: new Date(Date.now() - ago * 60000).toISOString(),
    total: items.reduce((s, x) => s + x[3] * x[4], 0),
    items: items.map(([name, variant, addons, qty, unit_price]) => ({
      name,
      variant,
      addons,
      qty,
      unit_price,
    })),
  });
}
function startDemo() {
  if (demo) return;
  demo = true;
  $("mode").textContent = "Demo mode";
  $("sim").hidden = false;
  addDemo(0, 12);
  addDemo(1, 6);
  addDemo(2, 2);
  data[1].status = "preparing";
  data[2].status = "ready";
}

/* ---------- events ---------- */
$("snd").onclick = () => {
  sound = !sound;
  $("snd").textContent = sound ? "🔔 Sound on" : "🔕 Sound off";
  if (sound) beep();
};
$("hist").onclick = () => {
  showDone = !showDone;
  $("hist").textContent = showDone ? "Hide finished" : "Show finished";
  draw();
};
$("sim").onclick = () => {
  addDemo();
  detectNew();
  draw();
};
$("q").oninput = (e) => {
  query = e.target.value.trim().toLowerCase();
  draw();
};
$("types").onclick = (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  typeFilter = b.dataset.t;
  document
    .querySelectorAll("#types .chip")
    .forEach((c) => c.classList.toggle("on", c === b));
  draw();
};
$("board").onclick = (e) => {
  const receipt = e.target.closest("[data-receipt]");
  if (receipt) return openReceipt(receipt.dataset.receipt);
  const b = e.target.closest("button[data-id]");
  if (b) return setStatus(b.dataset.id, b.dataset.s);
  const c = e.target.closest("[data-open]");
  if (c) openDetail(c.dataset.open);
};
// drag a ticket onto another column to change its status
$("board").addEventListener("dragstart", (e) => {
  const c = e.target.closest(".order");
  if (!c) return;
  dragging = true;
  c.classList.add("drag");
  e.dataTransfer.setData("text/plain", c.dataset.open);
});
$("board").addEventListener("dragend", () => {
  dragging = false;
  draw();
});
$("board").addEventListener("dragover", (e) => {
  const c = e.target.closest(".col");
  if (!c) return;
  e.preventDefault();
  document
    .querySelectorAll(".col")
    .forEach((x) => x.classList.toggle("over", x === c));
});
$("board").addEventListener("drop", (e) => {
  const c = e.target.closest(".col");
  if (!c) return;
  e.preventDefault();
  dragging = false;
  setStatus(e.dataTransfer.getData("text/plain"), c.dataset.s);
});
const tick = () => {
  $("clock").textContent = new Date().toLocaleTimeString("en-PH", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Manila",
  });
};
tick();
setInterval(tick, 15000);

let adminPollFailures = 0;
async function pollAdminDashboard() {
  let failed = false;
  await load();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await loadSales();
  if ($("mode").textContent.includes("Offline") || $("mode").textContent.includes("Login required")) {
    failed = true;
  }
  adminPollFailures = failed ? adminPollFailures + 1 : 0;
  if (adminPollFailures >= 3) $("mode").textContent = "○ Offline, retrying…";
  setTimeout(pollAdminDashboard, 5000);
}
pollAdminDashboard();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    clearTimeout(window._adminVisibilityPoll);
    window._adminVisibilityPoll = setTimeout(pollAdminDashboard, 100);
  }
});

/* ---------- receipt dialog ---------- */
function openReceipt(url) {
  $("receiptImage").src = url;
  $("receiptDlg").showModal();
}
$("closeReceipt").onclick = () => $("receiptDlg").close();

/* ---------- sales report ---------- */
function manilaDate() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function configureDateControls() {
  const today = manilaDate();
  $("sales-date").max = today;
  $("report-date").max = today;
}
async function loadRangeReport(from, to) {
  try {
    const r = await fetch(`/api/admin/sales?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&date=${encodeURIComponent(to)}`);
    if (!r.ok) throw 0;
    reportData = await r.json();
    $("report-sales").textContent = peso(reportData.sales);
    $("report-count").textContent = reportData.orderCount;
    $("report-cash").textContent = peso(reportData.cashSales);
    $("report-ewallet").textContent = peso(reportData.ewalletSales);
    $("report-bank").textContent = peso(reportData.bankSales);
    $("report-cash-count").textContent = `${reportData.cashOrders} orders`;
    $("report-ewallet-count").textContent = `${reportData.ewalletOrders} orders`;
    $("report-bank-count").textContent = `${reportData.bankOrders} orders`;
  } catch (_) {
    $("reportOrders").innerHTML = '<p class="meta">Could not load sales report.</p>';
  }
}
$("sales-date").value = manilaDate();
$("report-date").value = manilaDate();
$("sales-date-label").textContent = formatDateLabel(manilaDate());
$("report-date-label").textContent = formatDateLabel(manilaDate());
configureDateControls();
$("sales-date").onchange = null;
async function loadSales() {
  const date = $("sales-date").value || manilaDate();
  try {
    const r = await fetch(`/api/admin/sales?date=${encodeURIComponent(date)}`, { credentials: "include" });
    if (r.status === 401) {
      window.location.href = "/?admin=1";
      return;
    }
    if (!r.ok) throw 0;
    const s = await r.json();
    $("s-n").textContent = s.orderCount;
    $("s-s").textContent = peso(s.sales);
    $("cash-sales").textContent = peso(s.cashSales);
    $("ewallet-sales").textContent = peso(s.ewalletSales);
    $("bank-sales").textContent = peso(s.bankSales);
    $("ewallet-orders").textContent = `${s.ewalletOrders} orders`;
    $("bank-orders").textContent = `${s.bankOrders} orders`;
    $("top-title").textContent = date === manilaDate() ? "Top sellers today" : "Top sellers";
    $("top").innerHTML = s.topSellers.length
      ? s.topSellers.map((x) => `<div class="bar"><div><span>${esc(x.name)}</span><b>${x.quantity}</b></div><i style="width:${Math.max(8, x.quantity / s.topSellers[0].quantity * 100)}%"></i></div>`).join("")
      : '<p class="meta">No finished sales yet.</p>';
  } catch (_) {
    $("top").innerHTML = '<p class="meta">Could not load sales.</p>';
  }
}
async function openSalesReport() {
  $("report-date").value = $("sales-date").value || manilaDate();
  await loadReport($("report-date").value);
  $("salesDlg").showModal();
}

async function loadReport(date) {
  try {
    const r = await fetch(`/api/admin/sales?date=${encodeURIComponent(date)}`);
    if (!r.ok) throw 0;
    reportData = await r.json();
    $("report-sales").textContent = peso(reportData.sales);
    $("report-count").textContent = reportData.orderCount;
    $("report-cash").textContent = peso(reportData.cashSales);
    $("report-ewallet").textContent = peso(reportData.ewalletSales);
    $("report-bank").textContent = peso(reportData.bankSales);
    $("report-cash-count").textContent = `${reportData.cashOrders} orders`;
    $("report-ewallet-count").textContent = `${reportData.ewalletOrders} orders`;
    $("report-bank-count").textContent = `${reportData.bankOrders} orders`;

    $("reportOrders").innerHTML = reportData.orders.length
      ? reportData.orders
          .map((o) => {
            const items = o.items
              .map((i) => `${i.qty}× ${esc(i.name)} (${esc(i.variant)}${i.addons ? " · " + esc(i.addons) : ""})`)
              .join("<br>");
            const time = new Date(o.created_at).toLocaleTimeString("en-PH", {
              timeZone: "Asia/Manila",
              hour: "numeric",
              minute: "2-digit",
            });
            return `<article class="report-order"><div><b>#${esc(o.order_no)}</b><small>${esc(time)} · ${esc(o.customer)} · ${esc(o.type)}</small></div><div>${items}</div><div class="report-payment"><b>${esc(o.payment_method || "Cash")}</b>${o.reference_number ? `<small>Ref #${esc(o.reference_number)}</small>` : ""}</div><b>${peso(o.total)}</b></article>`;
          })
          .join("")
      : '<p class="meta">No finished orders for this date.</p>';

    $("auditGallery").innerHTML = reportData.receipts.length
      ? reportData.receipts
          .map((r) => `<button class="audit-card" type="button" data-audit-url="${esc(r.receiptUrl)}"><img src="${esc(r.receiptUrl)}" alt="Receipt for order #${esc(r.orderNo)}" /><div><b>#${esc(r.orderNo)}</b><span>Ref #${esc(r.referenceNumber || "—")}</span><strong>${peso(r.total)}</strong></div></button>`)
          .join("")
      : '<p class="meta">No digital receipts for this date.</p>';
  } catch (_) {
    $("reportOrders").innerHTML = '<p class="meta">Could not load sales report.</p>';
  }
}

function csvCell(value) {
  const text = String(value ?? "");
  return '"' + text.replaceAll('"', '""') + '"';
}

async function exportActiveSalesCsv() {
  const filter = activeSalesFilter.from
    ? activeSalesFilter
    : { type: "today", from: manilaDate(), to: manilaDate() };
  try {
    const r = await fetch(`/api/admin/sales?from=${encodeURIComponent(filter.from)}&to=${encodeURIComponent(filter.to)}&date=${encodeURIComponent(filter.to)}`);
    if (!r.ok) throw 0;
    downloadSalesCsv(await r.json(), filter);
  } catch (_) {
    toast("Could not prepare the CSV export.");
  }
}

function downloadSalesCsv(data, filter) {
  const headers = [
    "Order #", "Date & Time (Asia/Manila)", "Customer Name", "Order Type", "Items",
    "Payment Method", "Payment Provider", "Reference Number", "Receipt URL", "OCR Verified", "Cancel Reason", "Total Amount",
  ];
  const rows = data.orders.map((o) => {
    const time = new Date(o.created_at).toLocaleString("en-PH", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const items = o.items
      .map((i) => `${i.qty}x ${i.name} (${i.variant}${i.addons ? " + " + i.addons : ""})`)
      .join("; ");
    return [
      o.order_no, time, o.customer, o.type, items,
      o.payment_method || "Cash", o.payment_provider || "", o.reference_number || "", o.receipt_url || "", o.ocr_verified ? "Yes" : "No", o.cancel_reason || "", o.total,
    ];
  });
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  const suffix = filter.from === filter.to ? filter.to : `${filter.from}-to-${filter.to}`;
  link.download = `silong-sales-${suffix}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

/* ---------- logout ---------- */
$("logout").onclick = async () => {
  await fetch("/api/admin/logout", { method: "POST" });
  window.location.href = "/";
};

$("salesCard").onclick = openSalesReport;
$("closeSales").onclick = () => $("salesDlg").close();
$("report-date").onchange = (e) => loadReport(e.target.value);
$("exportCsv").onclick = exportActiveSalesCsv;
$("sidebar-export-csv").onclick = exportActiveSalesCsv;
$("sidebar-view-receipts").onclick = async () => {
  await openSalesReport();
  document.querySelector('[data-report-tab="receipts"]')?.click();
};

document.querySelectorAll("[data-report-tab]").forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll("[data-report-tab]").forEach((t) => t.classList.toggle("on", t === tab));
    const receipts = tab.dataset.reportTab === "receipts";
    $("salesSummary").hidden = receipts;
    $("receiptGallery").hidden = !receipts;
  };
});

$("auditGallery").onclick = (e) => {
  const card = e.target.closest("[data-audit-url]");
  if (card) openReceipt(card.dataset.auditUrl);
};

/* ---------- calendar ---------- */
function dateFromIso(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

function shiftManilaDate(iso, days) {
  const date = dateFromIso(iso);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function yesterdayDate() {
  return shiftManilaDate(manilaDate(), -1);
}

function formatDateLabel(iso) {
  return dateFromIso(iso).toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
function renderBrandedCalendar(kind) {
  const input = $(kind === "sales" ? "sales-date" : "report-date");
  const calendar = $(kind === "sales" ? "sales-calendar" : "report-calendar");
  const selected = input.value || manilaDate();
  const selectedDate = dateFromIso(selected);
  calendarMonth = calendarMonth || new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  const year = calendarMonth.getFullYear();
  const month = calendarMonth.getMonth();
  const today = manilaDate();
  const monthName = new Date(year, month, 1).toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila", month: "long", year: "numeric",
  });
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weekdays = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
  let days = weekdays.map((d) => `<span class="calendar-weekday">${d}</span>`).join("");
  for (let i = 0; i < firstWeekday; i++) days += '<span class="calendar-empty"></span>';
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const future = iso > today;
    const active = iso === selected;
    days += `<button type="button" class="calendar-day ${active ? "selected" : ""}" data-calendar-date="${iso}" data-calendar-kind="${kind}" ${future ? "disabled" : ""}>${day}</button>`;
  }
  calendar.innerHTML = `<header class="calendar-header"><button type="button" data-calendar-month="-1" aria-label="Previous month">‹</button><b>${esc(monthName)}</b><button type="button" data-calendar-month="1" aria-label="Next month">›</button></header><div class="calendar-grid">${days}</div>`;
  calendar.hidden = false;
}

function closeAllCalendars() {
  $("sales-calendar").hidden = true;
  $("report-calendar").hidden = true;
}

function setSalesDate(iso, source = "calendar") {
  if (iso > manilaDate()) iso = manilaDate();
  if (!["today", "yesterday", "week"].includes(source))
    activeSalesFilter = { type: "date", from: iso, to: iso };
  $("sales-date").value = iso;
  $("sales-date-label").textContent = formatDateLabel(iso);
  $("report-date").value = iso;
  $("report-date-label").textContent = formatDateLabel(iso);
  document.querySelectorAll("[data-date-preset]").forEach((b) => b.classList.remove("on"));
  if (source === "today") document.querySelector('[data-date-preset="today"]')?.classList.add("on");
  if (source === "yesterday") document.querySelector('[data-date-preset="yesterday"]')?.classList.add("on");
  if (source === "week") document.querySelector('[data-date-preset="week"]')?.classList.add("on");
  closeAllCalendars();
  loadSales();
  if ($("salesDlg").open) loadReport(iso);
}

/* ---------- calendar navigation and presets ---------- */
document.querySelectorAll("[data-date-preset]").forEach((button) => {
  button.onclick = () => {
    document.querySelectorAll("[data-date-preset]").forEach((b) => b.classList.toggle("on", b === button));
    const preset = button.dataset.datePreset;
    if (preset === "today") {
      activeSalesFilter = { type: "today", from: manilaDate(), to: manilaDate() };
      setSalesDate(manilaDate(), "today");
    }
    if (preset === "yesterday") {
      const date = yesterdayDate();
      activeSalesFilter = { type: "yesterday", from: date, to: date };
      setSalesDate(date, "yesterday");
    }
    if (preset === "week") {
      activeSalesFilter = { type: "week", from: shiftManilaDate(manilaDate(), -6), to: manilaDate() };
      setSalesDate(manilaDate(), "week");
      if ($("salesDlg").open) loadRangeReport(shiftManilaDate(manilaDate(), -6), manilaDate());
    }
  };
});

document.querySelectorAll("[data-date-step]").forEach((button) => {
  button.onclick = () => setSalesDate(shiftManilaDate($("sales-date").value || manilaDate(), Number(button.dataset.dateStep)));
});

document.querySelectorAll("[data-report-step]").forEach((button) => {
  button.onclick = () => setSalesDate(shiftManilaDate($("report-date").value || manilaDate(), Number(button.dataset.reportStep)), "calendar");
});

document.querySelectorAll("[data-calendar-toggle]").forEach((button) => {
  button.onclick = (event) => {
    event.stopPropagation();
    const kind = button.dataset.calendarToggle;
    const calendar = $(kind === "sales" ? "sales-calendar" : "report-calendar");
    const wasHidden = calendar.hidden;
    closeAllCalendars();
    if (wasHidden) renderBrandedCalendar(kind);
  };
});

document.addEventListener("click", (event) => {
  if (!event.target.closest(".branded-date")) closeAllCalendars();
  const monthButton = event.target.closest("[data-calendar-month]");
  if (monthButton) {
    event.stopPropagation();
    const selectedKind = monthButton.closest(".branded-calendar").id.startsWith("sales") ? "sales" : "report";
    calendarMonth.setMonth(calendarMonth.getMonth() + Number(monthButton.dataset.calendarMonth));
    renderBrandedCalendar(selectedKind);
  }
  const day = event.target.closest("[data-calendar-date]");
  if (day) setSalesDate(day.dataset.calendarDate, "calendar");
});

/* ---------- audit calendar ---------- */
function setAuditDate(iso) {
  if (iso > manilaDate()) iso = manilaDate();
  auditRange = { from: iso, to: iso, preset: "custom" };
  $("auditCustomDate").value = iso;
  $("audit-date-label").textContent = formatDateLabel(iso);
  $("audit-calendar").hidden = true;
  document.querySelectorAll(".audit-preset").forEach((b) => b.classList.remove("on"));
  loadAuditLedger();
}

function renderAuditCalendar() {
  const calendar = $("audit-calendar");
  const selected = $("auditCustomDate").value || manilaDate();
  const selectedDate = dateFromIso(selected);
  auditCalendarMonth = auditCalendarMonth || new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1);
  const year = auditCalendarMonth.getFullYear();
  const month = auditCalendarMonth.getMonth();
  const today = manilaDate();
  const monthName = new Date(year, month, 1).toLocaleDateString("en-PH", { timeZone:"Asia/Manila", month:"long", year:"numeric" });
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weekdays = ["Su","Mo","Tu","We","Th","Fr","Sa"];
  let days = weekdays.map((d) => `<span class="calendar-weekday">${d}</span>`).join("");
  for (let i = 0; i < firstWeekday; i++) days += '<span class="calendar-empty"></span>';
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(month + 1).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
    const future = iso > today;
    const active = iso === selected;
    days += `<button type="button" class="calendar-day ${active ? "selected" : ""}" data-audit-date="${iso}" ${future ? "disabled" : ""}>${day}</button>`;
  }
  calendar.innerHTML = `<header class="calendar-header"><button type="button" data-audit-month="-1" aria-label="Previous month">‹</button><b>${esc(monthName)}</b><button type="button" data-audit-month="1" aria-label="Next month">›</button></header><div class="calendar-grid">${days}</div>`;
  calendar.hidden = false;
}

/* ---------- menu & price manager ---------- */

async function apiJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  if (response.status === 401) {
    window.location.href = "/";
    throw new Error("Login required");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function loadMenuManager() {
  try {
    menuManagerData = await apiJson("/api/admin/menu");
    renderMenuManager();
  } catch (error) {
    toast(error.message);
  }
}

function renderMenuManager() {
  if (!menuManagerData) return;
  const categorySelect = $("menuAddCategory");
  categorySelect.innerHTML = menuManagerData.categories.length
    ? menuManagerData.categories.map((category) => `<option value="${esc(category.id)}">${esc(category.name)}</option>`).join("")
    : '<option value="">No categories</option>';

  $("menuAddons").innerHTML = menuManagerData.addons.map((addon, index) => `
    <div class="addon-row" data-addon-index="${index}">
      <label class="addon-name"><span>Add-on</span><input aria-label="Add-on name" value="${esc(addon.name)}" data-addon-name disabled></label>
      <label class="addon-price"><span>Price</span><input aria-label="Add-on price" type="number" min="0" value="${addon.price}" data-addon-price></label>
      <label class="stock-switch"><input type="checkbox" data-addon-available ${addon.is_available ? "checked" : ""}> <span>${addon.is_available ? "Available" : "Sold out"}</span></label>
      <button type="button" class="addon-save" data-addon-save>Save</button>
    </div>`).join("") || '<div class="menu-empty">No add-ons yet.</div>';

  $("menuManagerCategories").innerHTML = menuManagerData.categories.map((category) => `
    <section class="menu-category">
      <header class="menu-category-header"><h3>${esc(category.name)}</h3><span>${category.items.length} item${category.items.length === 1 ? "" : "s"}</span></header>
      ${category.items.map((item) => `
        <article class="menu-item-row ${item.is_available ? "" : "sold-out"}" data-item-id="${item.id}">
          <div class="menu-item-main">
            <div class="menu-item-heading">
              <label><span>Item name</span><input value="${esc(item.n)}" data-item-name maxlength="100"></label>
              <span class="category-badge">${esc(category.name)}</span>
            </div>
            <label class="menu-description"><span>Description</span><input value="${esc(item.d || "")}" data-item-description maxlength="300" placeholder="Optional description"></label>
            <label class="menu-category-select"><span>Category</span><select data-item-category>${menuManagerData.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === category.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
            <div class="variant-grid">
              ${item.variants.map((variant) => `
                <div class="variant-row" data-variant-id="${variant.id}">
                  <label><span>Variant</span><input aria-label="Variant name" value="${esc(variant.name)}" data-variant-name></label>
                  <label><span>Price ₱</span><input aria-label="Variant price" type="number" min="0" value="${variant.price}" data-variant-price></label>
                  <label class="stock-switch variant-switch"><input type="checkbox" data-variant-available ${variant.is_available ? "checked" : ""}><span>${variant.is_available ? "On" : "Off"}</span></label>
                </div>`).join("")}
              <button type="button" class="btn ghost add-variant" data-add-variant>＋ Add variant</button>
            </div>
          </div>
          <div class="menu-item-actions">
            <label class="stock-switch item-stock"><input type="checkbox" data-item-available ${item.is_available ? "checked" : ""}><span>${item.is_available ? "Available" : "Sold out"}</span></label>
            <button type="button" class="menu-save" data-item-save>Save</button>
            <button type="button" class="menu-delete" data-item-delete>Delete</button>
          </div>
        </article>`).join("") || '<div class="menu-empty">No items in this category.</div>'}
    </section>`).join("") || '<div class="menu-empty">No menu categories found.</div>';
}
$("menuManagerOpen").onclick = () => {
  $("menuDlg").showModal();
  loadMenuManager();
};
$("closeMenuManager").onclick = () => $("menuDlg").close();

$("menuAddForm").onsubmit = async (event) => {
  event.preventEvent?.();
  event.preventDefault();
  try {
    await apiJson("/api/admin/menu/items", {
      method: "POST",
      body: JSON.stringify({
        category_id: $("menuAddCategory").value,
        name: $("menuAddName").value,
        description: $("menuAddDescription").value,
        variants: [{ name: "Iced", price: $("menuAddPrice").value }],
      }),
    });
    event.target.reset();
    $("menuAddPrice").value = "99";
    toast("Menu item added");
    await loadMenuManager();
  } catch (error) { toast(error.message); }
};

$("menuManagerCategories").onclick = async (event) => {
  const row = event.target.closest(".menu-item-row");
  if (!row) return;
  const id = row.dataset.itemId;

  if (event.target.closest("[data-add-variant]")) {
    row.querySelector(".variant-grid").insertAdjacentHTML("beforeend", '<div class="variant-row" data-variant-id=""><input aria-label="Variant name" value="Variant" data-variant-name><input aria-label="Variant price" type="number" min="0" value="99" data-variant-price><label class="stock-switch"><input type="checkbox" data-variant-available checked><span>On</span></label></div>');
  }

  if (event.target.closest("[data-item-save]")) {
    const variants = [...row.querySelectorAll(".variant-row")].map((variantRow) => ({
      id: variantRow.dataset.variantId ? +variantRow.dataset.variantId : undefined,
      name: variantRow.querySelector("[data-variant-name]").value,
      price: variantRow.querySelector("[data-variant-price]").value,
      is_available: variantRow.querySelector("[data-variant-available]").checked,
    }));
    try {
      await apiJson(`/api/admin/menu/items/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: row.querySelector("[data-item-name]").value,
          description: row.querySelector("[data-item-description]").value,
          category_id: row.querySelector("[data-item-category]").value,
          is_available: row.querySelector("[data-item-available]").checked,
          variants,
        }),
      });
      toast("Menu item saved");
      await loadMenuManager();
    } catch (error) { toast(error.message); }
  }

  if (event.target.closest("[data-item-delete]")) {
    const deleteButton = event.target.closest("[data-item-delete]");
    if (!deleteButton.dataset.confirming) {
      deleteButton.dataset.confirming = "true";
      deleteButton.textContent = "Confirm Delete?";
      deleteButton.classList.add("confirm-delete");
      setTimeout(() => {
        if (deleteButton.isConnected) {
          deleteButton.removeAttribute("data-confirming");
          deleteButton.textContent = "Delete";
          deleteButton.classList.remove("confirm-delete");
        }
      }, 4000);
      return;
    }
    try {
      await apiJson(`/api/admin/menu/items/${id}`, { method: "DELETE" });
      toast("Menu item deleted");
      await loadMenuManager();
    } catch (error) { toast(error.message); }
  }
};

$("menuManagerCategories").onchange = async (event) => {
  const stock = event.target.closest("[data-item-available]");
  if (stock) {
    stock.closest(".stock-switch").querySelector("span").textContent = stock.checked ? "Available" : "Sold out";
    const row = stock.closest(".menu-item-row");
    try {
      await apiJson(`/api/admin/menu/items/${row.dataset.itemId}/availability`, { method:"PATCH", body: JSON.stringify({ available: stock.checked }) });
      row.classList.toggle("sold-out", !stock.checked);
      toast(stock.checked ? "Item is available" : "Item marked sold out");
    } catch (error) { toast(error.message); }
  }
  const variantStock = event.target.closest("[data-variant-available]");
  if (variantStock) variantStock.closest(".stock-switch").querySelector("span").textContent = variantStock.checked ? "On" : "Off";
};

$("menuAddons").onclick = async (event) => {
  const row = event.target.closest(".addon-row");
  if (!row) return;
  if (event.target.closest("[data-addon-save]")) {
    const name = row.querySelector("[data-addon-name]").value;
    try {
      await apiJson(`/api/admin/menu/addons/${encodeURIComponent(name)}`, {
        method: "PATCH",
        body: JSON.stringify({
          price: row.querySelector("[data-addon-price]").value,
          is_available: row.querySelector("[data-addon-available]").checked,
        }),
      });
      toast("Add-on saved");
      await loadMenuManager();
    } catch (error) { toast(error.message); }
  }
};

$("menuAddons").onchange = async (event) => {
  const stock = event.target.closest("[data-addon-available]");
  if (!stock) return;
  stock.closest(".stock-switch").querySelector("span").textContent = stock.checked ? "Available" : "Sold out";
  const row = stock.closest(".addon-row");
  try {
    await apiJson(`/api/admin/menu/addons/${encodeURIComponent(row.querySelector("[data-addon-name]").value)}`, {
      method: "PATCH",
      body: JSON.stringify({ price: row.querySelector("[data-addon-price]").value, is_available: stock.checked }),
    });
    toast(stock.checked ? "Add-on is available" : "Add-on marked sold out");
  } catch (error) { toast(error.message); }
};

$("addAddonBtn").onclick = () => {
  $("newAddonForm").hidden = false;
  $("newAddonName").focus();
};
$("cancelNewAddon").onclick = () => {
  $("newAddonForm").reset();
  $("newAddonForm").hidden = true;
};
$("newAddonForm").onsubmit = async (event) => {
  event.preventDefault();
  try {
    await apiJson("/api/admin/menu/addons", {
      method: "POST",
      body: JSON.stringify({ name: $("newAddonName").value, price: $("newAddonPrice").value }),
    });
    event.target.reset();
    $("newAddonPrice").value = "50";
    $("newAddonForm").hidden = true;
    toast("Add-on added");
    await loadMenuManager();
  } catch (error) { toast(error.message); }
};

$("newCategoryToggle").onclick = () => {
  $("newCategoryForm").hidden = false;
  $("newCategoryName").focus();
};
$("cancelNewCategory").onclick = () => {
  $("newCategoryForm").reset();
  $("newCategoryForm").hidden = true;
};
$("newCategoryForm").onsubmit = async (event) => {
  event.preventDefault();
  const name = $("newCategoryName").value.trim();
  if (!name) return;
  const id = name.toLowerCase().replace(/[^a-z0-9_-]/g,"-").replace(/^-+|-+$/g,"");
  try {
    await apiJson("/api/admin/menu/categories", { method:"POST", body:JSON.stringify({ id, name }) });
    event.target.reset();
    $("newCategoryForm").hidden = true;
    toast("Category added");
    await loadMenuManager();
  } catch (error) { toast(error.message); }
};

/* ---------- cancellation reason dialog ---------- */
document.querySelectorAll(".cancel-reason").forEach((button) => {
  button.onclick = () => {
    pendingCancelReason = button.dataset.reason;
    document.querySelectorAll(".cancel-reason").forEach((b) => b.classList.toggle("on", b === button));
    $("confirmCancel").disabled = false;
  };
});
$("cancelReasonClose").onclick = () => $("cancelDlg").close();
$("cancelForm").onsubmit = async (event) => {
  event.preventDefault();
  if (!pendingCancelId || !pendingCancelReason) return;
  try {
    const r = await fetch(`${API}/${pendingCancelId}`, {
      method:"PATCH",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({status:"cancelled", cancelReason:pendingCancelReason}),
    });
    if (!r.ok) throw 0;
    $("cancelDlg").close();
    await load();
    loadSales();
  } catch (_) { toast("Could not cancel the order."); }
}

/* ---------- Audit Safe ---------- */
function shiftIso(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}

async function loadAuditLedger() {
  const filter = $("auditFilter").value;
  try {
    const r = await fetch(`/api/admin/audit?from=${encodeURIComponent(auditRange.from)}&to=${encodeURIComponent(auditRange.to)}&filter=${encodeURIComponent(filter)}`);
    if (!r.ok) throw 0;
    const rows = await r.json();
    $("auditLedger").innerHTML = rows.length ? `
      <div class="audit-table-head"><span>Order</span><span>Customer / Payment</span><span>Reference / OCR</span><span>Receipt</span><span>Total / Status</span></div>
      ${rows.map((o) => {
        const time = new Date(o.created_at).toLocaleString("en-PH", { timeZone:"Asia/Manila", month:"short", day:"numeric", hour:"numeric", minute:"2-digit" });
        const receipt = o.receipt_url ? `<button type="button" class="audit-thumb" data-audit-url="${esc(o.receipt_url)}"><img src="${esc(o.receipt_url)}" alt="Receipt for #${esc(o.order_no)}"></button>` : '<span class="audit-none">Cash / no receipt</span>';
        return `<article class="audit-row"><div><b>#${esc(o.order_no)}</b><small>${esc(time)}</small></div><div><b>${esc(o.customer)}</b><small>${esc(o.payment_method || "Cash")}${o.payment_provider ? ` · ${esc(o.payment_provider)}` : ""}</small></div><div><code>${esc(o.reference_number || "—")}</code><span class="ocr-badge ${o.ocr_verified ? "verified" : "manual"}">${o.ocr_verified ? "Verified" : "Manual"}</span></div>${receipt}<div><b>${peso(o.total)}</b><small class="audit-status ${esc(o.status)}">${esc(o.status)}${o.cancel_reason ? `<br>${esc(o.cancel_reason)}` : ""}</small></div></article>`;
      }).join("")}
    ` : '<div class="menu-empty">No transactions match this audit filter.</div>';
  } catch (_) { $("auditLedger").innerHTML = '<div class="menu-empty">Could not load Audit Safe ledger.</div>'; }
}

$("auditSafeOpen").onclick = () => {
  $("auditDlg").showModal();
  auditRange={from:manilaDate(),to:manilaDate(),preset:"today"};
  $("auditCustomDate").value=manilaDate();
  $("audit-date-label").textContent=formatDateLabel(manilaDate());
  document.querySelectorAll(".audit-preset").forEach((b)=>b.classList.toggle("on",b.dataset.auditPreset==="today"));
  loadAuditLedger();
};
$("closeAudit").onclick = () => $("auditDlg").close();
document.querySelectorAll(".audit-preset").forEach((button) => {
  button.onclick = () => {
    document.querySelectorAll(".audit-preset").forEach((b)=>b.classList.toggle("on",b===button));
    if (button.dataset.auditPreset === "today") { auditRange={from:manilaDate(),to:manilaDate(),preset:"today"}; $("auditCustomDate").value=manilaDate(); $("audit-date-label").textContent=formatDateLabel(manilaDate()); }
    if (button.dataset.auditPreset === "yesterday") { const d=shiftIso(manilaDate(),-1); auditRange={from:d,to:d,preset:"yesterday"}; $("auditCustomDate").value=d; $("audit-date-label").textContent=formatDateLabel(d); }
    if (button.dataset.auditPreset === "week") { const d=shiftManilaDate(manilaDate(),-6); auditRange={from:d,to:manilaDate(),preset:"week"}; $("auditCustomDate").value=manilaDate(); $("audit-date-label").textContent=`${formatDateLabel(d)} – ${formatDateLabel(manilaDate())}`; }
    $("audit-calendar").hidden=true;
    loadAuditLedger();
  };
});
$("audit-date-toggle").onclick = (event) => {
  event.stopPropagation();
  const calendar=$("audit-calendar");
  const wasHidden=calendar.hidden;
  $("audit-calendar").hidden=true;
  if (wasHidden) renderAuditCalendar();
};
document.querySelectorAll("[data-audit-step]").forEach((button) => {
  button.onclick = () => setAuditDate(shiftManilaDate($("auditCustomDate").value || manilaDate(), Number(button.dataset.auditStep)));
});
$("auditDlg").addEventListener("click", (event) => {
  const monthButton=event.target.closest("[data-audit-month]");
  if (monthButton) { event.stopPropagation(); auditCalendarMonth.setMonth(auditCalendarMonth.getMonth()+Number(monthButton.dataset.auditMonth)); renderAuditCalendar(); return; }
  const day=event.target.closest("[data-audit-date]");
  if (day) setAuditDate(day.dataset.auditDate);
  if (!event.target.closest(".audit-date")) $("audit-calendar").hidden=true;
});
$("auditFilter").onchange = loadAuditLedger;
$("auditLedger").onclick = (event) => {
  const thumb=event.target.closest("[data-audit-url]");
  if (thumb) openReceipt(thumb.dataset.auditUrl);
};
$("auditExportCsv").onclick = async () => {
  const filter=$("auditFilter").value;
  const r=await fetch(`/api/admin/audit?from=${encodeURIComponent(auditRange.from)}&to=${encodeURIComponent(auditRange.to)}&filter=${encodeURIComponent(filter)}`);
  if(!r.ok){toast("Could not prepare audit export.");return;}
  const rows=await r.json();
  const headers=["Order #","Date & Time (Asia/Manila)","Customer","Payment Method","Payment Provider","Reference Number","Receipt URL","Receipt Hash","OCR Verified","Total","Status","Cancel Reason"];
  const csv=[headers,...rows.map((o)=>[o.order_no,new Date(o.created_at).toLocaleString("en-PH",{timeZone:"Asia/Manila"}),o.customer,o.payment_method||"Cash",o.payment_provider||"",o.reference_number||"",o.receipt_url||"",o.receipt_hash||"",o.ocr_verified?"Yes":"No",o.total,o.status,o.cancel_reason||""])].map((row)=>row.map(csvCell).join(",")).join("\r\n");
  const url=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");link.href=url;link.download=`silong-audit-${auditRange.from}-to-${auditRange.to}.csv`;link.click();URL.revokeObjectURL(url);
};