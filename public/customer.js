// Silong Café customer page. Talks to the Node/MySQL backend: GET /api/menu, POST /api/orders, GET /api/orders/:id
/* ---------- state & helpers ---------- */
const $ = (s) => {
  if (typeof s !== "string") return null;
  if (s.startsWith("#") || s.startsWith(".") || s.includes(" ")) {
    return document.querySelector(s);
  }
  return document.getElementById(s);
};

function readStoredArray(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch (_) {
    return [];
  }
}

function writeStoredArray(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.isArray(value) ? value : []));
  } catch (_) {}
}

function readStoredString(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch (_) {
    return "";
  }
}

function writeStoredString(key, value) {
  try {
    localStorage.setItem(key, String(value ?? ""));
  } catch (_) {}
}

const peso = (n) => "₱" + n;
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const ICON = {
  espresso: "☕",
  classic: "☕",
  signature: "✨",
  noncoffee: "🍓",
  matcha: "🍵",
  frappe: "🥤",
  yogurt: "🍑",
  kislap: "🫧",
};
let M,
  demo = false,
  mode = "",
  q = "",
  type = "Dine-in";
let cart = readStoredArray("silongCart");
let paymentMethod = "Cash";
let receiptFile = null;
let favs = new Set(readStoredArray("silongFavs"));
let paymentProvider = "";

let receiptHashPromise = null;
let receiptUploadPromise = null;
let receiptOcrPromise = null;
let receiptOcrVerified = false;
let lastScannedReceiptText = "";
let audioCtx = null;
let customerSse = null;
let customerSseOrderId = null;
let customerSseConnected = false;
let customerServerless = false;
let lastTrackedOrderData = null;
let lastNotifiedKey = "";

const PAYMENT_PROVIDER_RULES = {
  GCash: { regex: /^\d{13}$/, min: 13, max: 13, numeric: true, help: "GCash requires exactly 13 numeric digits" },
  Maya: { regex: /^[A-Za-z0-9]{12,24}$/, min: 12, max: 24, help: "Maya requires 12 to 24 alphanumeric characters" },
  MariBank: { regex: /^[A-Za-z0-9]{10,24}$/, min: 10, max: 24, help: "MariBank requires 10 to 24 alphanumeric characters" },
  GrabPay: { regex: /^[A-Za-z0-9]{10,24}$/, min: 10, max: 24, help: "GrabPay requires 10 to 24 alphanumeric characters" },
  BDO: { regex: /^[A-Za-z0-9]{8,24}$/, min: 8, max: 24, help: "BDO requires 8 to 24 alphanumeric characters" },
  BPI: { regex: /^[A-Za-z0-9]{10,22}$/, min: 10, max: 22, help: "BPI requires 10 to 22 alphanumeric characters" },
  UnionBank: { regex: /^[A-Za-z0-9]{10,22}$/, min: 10, max: 22, help: "UnionBank requires 10 to 22 alphanumeric characters" },
  Metrobank: { regex: /^[A-Za-z0-9]{10,22}$/, min: 10, max: 22, help: "Metrobank requires 10 to 22 alphanumeric characters" },
  GoTyme: { regex: /^[A-Za-z0-9]{10,22}$/, min: 10, max: 22, help: "GoTyme requires 10 to 22 alphanumeric characters" },
};
const all = () =>
  M.categories.flatMap((c) => c.items.map((i) => ({ ...i, cat: c.id })));
const find = (n) => all().find((i) => i.n === n);
const unit = (l) => {
  const item = find(l.name);
  if (!item) return 0;
  const option = item.p.find((o) => o[0] === l.variant);
  const variantPrice = option ? Number(option[1]) || 0 : 0;
  const addonsTotal = (l.addons || []).reduce((sum, name) => {
    const addon = M.addons.find((x) => x.name === name);
    return sum + (addon ? Number(addon.price) || 0 : 0);
  }, 0);
  return variantPrice + addonsTotal;
};
const sum = () => cart.reduce((s, l) => s + unit(l) * l.qty, 0),
  count = () => cart.reduce((s, l) => s + l.qty, 0);
const save = () => {
  localStorage.setItem("silongCart", JSON.stringify(cart));
  drawBar();
};
function unlockAudio() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    audioCtx = audioCtx || new Ctor();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  } catch (_) {}
}
function chime(kind = "info") {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    audioCtx = audioCtx || new Ctor();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    const notes =
      kind === "ready"
        ? [523.25, 659.25, 783.99]
        : kind === "cancelled"
          ? [392.0, 293.66]
          : [440.0, 554.37];
    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const t = audioCtx.currentTime + i * 0.14;
      osc.type = "sine";
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
      osc.start(t);
      osc.stop(t + 0.32);
    });
  } catch (_) {}
}
function toast(msg, kind = "") {
  const prefix =
    kind === "ready" ? "🛎 " : kind === "info" ? "☕ " : kind === "warn" ? "⚠️ " : "";
  const t = document.createElement("div");
  t.className = "toast" + (kind ? " " + kind : "");
  t.textContent = prefix + msg;
  $("#toasts").appendChild(t);
  const ttl = kind === "ready" || kind === "warn" ? 4500 : 2400;
  setTimeout(() => t.remove(), ttl);
}
function sendDesktopNotification(title, body) {
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, tag: "silong-order-status" });
    }
  } catch (_) {}
}
function updateNotifyButton(status = "") {
  const btn = $("#notifyBtn");
  if (!btn) return;
  const active = ["new", "preparing", "ready"].includes(status || poll.last || "");
  if (!("Notification" in window) || !active || Notification.permission === "denied") {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  if (Notification.permission === "granted") {
    btn.textContent = "✓ Notifications enabled";
    btn.disabled = true;
  } else {
    btn.textContent = "🔔 Notify me when ready";
    btn.disabled = false;
  }
}

let isCafeOpenNow = true;
let cafeHoursHint = "";
function updateClosedNotice() {
  const notice = $("#closedNotice");
  if (!notice) return;
  if (isCafeOpenNow) {
    notice.hidden = true;
    notice.textContent = "";
    return;
  }
  notice.hidden = false;
  notice.textContent = `Silong Café is currently closed (Manila time${cafeHoursHint ? " · " + cafeHoursHint : ""}). You can still submit an advance order or check with staff at the counter.`;
}
function hours() {
  // Manila time
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
      hour12: false,
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  const t = (+p.hour % 24) * 60 + +p.minute,
    wk = ["Mon", "Tue", "Wed", "Thu"].includes(p.weekday);
  const open = wk ? t >= 420 && t < 1380 : t >= 600;
  isCafeOpenNow = open;
  cafeHoursHint = wk ? "Mon–Thu 7:00 AM – 11:00 PM" : "Fri–Sun 10:00 AM – 12:00 MN";
  $("#open").innerHTML =
    `<span class="dot"></span>${open ? "Open now" : "Closed right now · Advance orders welcome"}`;
  $("#hours").classList.toggle("open", open);
  updateClosedNotice();
}
function addLine(name, variant, addons, qty) {
  const k = (l) => l.name + l.variant + l.addons.join(),
    nl = { name, variant, addons, qty },
    ex = cart.find((l) => k(l) === k(nl));
  ex ? (ex.qty += qty) : cart.push(nl);
  save();
  $("#bar").classList.add("bump");
  setTimeout(() => $("#bar").classList.remove("bump"), 300);
  toast(`Added ${qty} × ${name}`);
}
function drawBar() {
  $("#bar").classList.toggle("show", count() > 0);
  $("#bc").textContent =
    `View order · ${count()} item${count() > 1 ? "s" : ""}`;
  $("#bt").textContent = peso(sum());
}

/* ---------- menu ---------- */
const visible = (i) =>
  (!q || (i.n + " " + (i.d || "")).toLowerCase().includes(q)) &&
  (mode === "" ||
    (mode === "best"
      ? i.t === "best"
      : mode === "fav"
        ? favs.has(i.n)
        : i.p.some((o) => o[0] === mode)));
function renderMenu() {
  const cats = M.categories
    .map((c) => ({ ...c, list: c.items.filter(visible) }))
    .filter((c) => c.list.length);
  $("#tabs").innerHTML = cats
    .map((c) => `<a href="#${esc(c.id)}">${ICON[c.id] || "☕"} ${esc(c.name)}</a>`)
    .join("");
  const emptyHtml =
    mode === "fav" && favs.size === 0
      ? '<div class="none">No favorites saved yet. Tap ♡ on any drink to save it here.<br><button type="button" class="btn ghost empty-action-btn" data-reset-filters>Show full menu</button></div>'
      : '<div class="none">Nothing matches your search or filter.<br><button type="button" class="btn ghost empty-action-btn" data-reset-filters>Show full menu</button></div>';
  $("#menu").innerHTML =
    cats
      .map(
        (c) =>
          `<section class="cat" id="${esc(c.id)}"><h2>${esc(c.name)}</h2>${c.note ? `<p class="note">${esc(c.note)}</p>` : ""}<div class="grid">${c.list
            .map((i) => {
              const lo = Math.min(...i.p.map((o) => o[1])),
                multi = i.p.length > 1 && i.p[0][1] !== i.p[1][1];
              return `<article class="item" data-n="${esc(i.n)}" tabindex="0" role="button" aria-label="Customize ${esc(i.n)}">
      <div class="item-header">
        <div class="ico" aria-hidden="true">${ICON[c.id] || "☕"}</div>
        <div class="item-content"><b>${esc(i.n)}</b>
          ${i.t && M.tags?.[i.t] ? `<span class="badge ${esc(i.t)}">${esc(M.tags[i.t])}</span>` : ""}
          ${i.d ? `<small>${esc(i.d)}</small>` : ""}
        </div>
        <div class="item-actions">
          <button class="fav ${favs.has(i.n) ? "on" : ""}" data-fav aria-label="Favorite ${esc(i.n)}" aria-pressed="${favs.has(i.n)}">${favs.has(i.n) ? "♥" : "♡"}</button>
          <button class="add" data-quick aria-label="Quick add ${esc(i.n)}">+</button>
        </div>
      </div>
      <div class="pr"><span>${i.p.map((o) => esc(o[0])).join(" / ")}</span><span>${multi ? "from " : ""}${peso(lo)}</span></div>
    </article>`;
            })
            .join("")}</div></section>`,
      )
      .join("") || emptyHtml;
  observe();
}
function observe() {
  if (renderMenu.io) renderMenu.io.disconnect();
  renderMenu.io = new IntersectionObserver(updateActiveCategory, {
    rootMargin: "-30% 0px -65% 0px",
  });
  document
    .querySelectorAll("section.cat")
    .forEach((s) => renderMenu.io.observe(s));

  if (!observe.scrollReady) {
    observe.scrollReady = true;
    window.addEventListener(
      "scroll",
      () => {
        cancelAnimationFrame(observe.frame);
        observe.frame = requestAnimationFrame(updateActiveCategory);
      },
      { passive: true },
    );
    window.addEventListener("resize", updateActiveCategory);
  }
  updateActiveCategory();
}
$("#menu").onclick = (e) => {
  if (e.target.closest("[data-reset-filters]")) {
    q = "";
    mode = "";
    $("#search").value = "";
    document.querySelectorAll("#filters .chip").forEach((c) => c.classList.toggle("on", c.dataset.f === ""));
    return renderMenu();
  }
  const card = e.target.closest(".item");
  if (!card) return;
  const it = find(card.dataset.n);
  if (!it) return;
  if (e.target.closest("[data-fav]")) {
    favs.has(it.n) ? favs.delete(it.n) : favs.add(it.n);
    localStorage.setItem("silongFavs", JSON.stringify([...favs]));
    return renderMenu();
  }
  if (e.target.closest("[data-quick]"))
    return addLine(
      it.n,
      (it.p.find(
        (o) => o[0] === (mode === "Hot" || mode === "Iced" ? mode : ""),
      ) || it.p[0])[0],
      [],
      1,
    );
  openItem(it);
};
$("#menu").onkeydown = (e) => {
  if (e.key === "Enter" && e.target.classList.contains("item"))
    openItem(find(e.target.dataset.n));
};
$("#search").oninput = (e) => {
  q = e.target.value.trim().toLowerCase();
  renderMenu();
};
$("#filters").onclick = (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  mode = b.dataset.f;
  document
    .querySelectorAll("#filters .chip")
    .forEach((c) => c.classList.toggle("on", c === b));
  renderMenu();
};

/* quick order dropdowns */
function fillQuickCategories(preserve = false) {
  const prevCat = preserve ? $("#qc").value : "";
  const prevItem = preserve ? $("#qi").value : "";
  const prevVar = preserve ? $("#qv").value : "";

  $("#qc").innerHTML = M.categories
    .map((c, i) => `<option value="${i}">${esc(c.name)}</option>`)
    .join("");
  if (preserve && prevCat !== "" && M.categories[prevCat]) {
    $("#qc").value = prevCat;
  }
  fillQ(preserve ? prevItem : "", preserve ? prevVar : "");
}
function fillQ(preferredItem = "", preferredVariant = "") {
  const cat = M.categories[$("#qc").value] || M.categories[0];
  if (!cat) {
    $("#qi").innerHTML = "";
    $("#qv").innerHTML = "";
    updateQuickTotal();
    return;
  }
  $("#qi").innerHTML = cat.items
    .map((i) => `<option value="${esc(i.n)}">${esc(i.n)}</option>`)
    .join("");
  if (preferredItem && cat.items.some((i) => i.n === preferredItem)) {
    $("#qi").value = preferredItem;
  }
  fillV(preferredVariant);
}
function fillV(preferredVariant = "") {
  const item = find($("#qi").value);
  if (!item) {
    $("#qv").innerHTML = "";
    updateQuickTotal();
    return;
  }
  $("#qv").innerHTML = item.p
    .map((o) => `<option value="${esc(o[0])}">${esc(o[0])} · ${peso(o[1])}</option>`)
    .join("");
  if (preferredVariant && item.p.some((o) => o[0] === preferredVariant)) {
    $("#qv").value = preferredVariant;
  }
  updateQuickTotal();
}
$("#qc").onchange = () => fillQ();
$("#qi").onchange = () => fillV();
$("#qv").onchange = updateQuickTotal;
$("#qq").onchange = updateQuickTotal;
$("#qa").onclick = () => {
  const itemName = $("#qi").value;
  const variantName = $("#qv").value;
  if (!itemName || !variantName) {
    toast("Please choose an available drink first.", "warn");
    return;
  }
  addLine(itemName, variantName, [], Math.max(1, +$("#qq").value || 1));
};
function updateQuickTotal() {
  const item = find($("#qi").value);
  const variant = item?.p.find((option) => option[0] === $("#qv").value);
  const qty = Math.max(1, +$("#qq").value || 1);
  const total = variant ? variant[1] * qty : 0;
  $("#qa").textContent = `Add to order · ${peso(total)}`;
}

/* ---------- item sheet ---------- */
function openItem(it) {
  if (!it || !Array.isArray(it.p) || !it.p.length) {
    toast("This drink is currently unavailable.", "warn");
    return;
  }
  const d = $("#itemDlg");
  let opt = Math.max(
      0,
      it.p.findIndex((o) => o[0] === mode),
    ),
    qty = 1;
  const ad = new Set();
  const draw = () => {
    const u = (it.p[opt]?.[1] || 0) + [...ad].reduce((s, i) => s + (M.addons[i]?.price || 0), 0);
    d.innerHTML = `<form method="dialog" class="sheet"><h3>${esc(it.n)}</h3>${it.d ? `<p class="muted">${esc(it.d)}</p>` : ""}
      <p class="lbl">Choose one</p><div class="chips">${it.p.map((o, i) => `<button type="button" class="chip ${i === opt ? "on" : ""}" data-o="${i}">${esc(o[0])} · ${peso(o[1])}</button>`).join("")}</div>
      <p class="lbl">Add-ons</p><div class="chips">${M.addons.map((a, i) => `<button type="button" class="chip ${ad.has(i) ? "on" : ""}" data-a="${i}">${esc(a.name)} +${peso(a.price)}</button>`).join("")}</div>
      <div class="row"><div class="step"><button type="button" data-q="-1" aria-label="Less">−</button><span>${qty}</span><button type="button" data-q="1" aria-label="More">+</button></div>
      <button type="button" class="btn" data-add>Add to order · ${peso(u * qty)}</button></div><button class="x" value="cancel" aria-label="Close">×</button></form>`;
  };
  d.onclick = (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.o) opt = +t.dataset.o;
    else if (t.dataset.a) {
      const i = +t.dataset.a;
      ad.has(i) ? ad.delete(i) : ad.add(i);
    } else if (t.dataset.q) qty = Math.min(20, Math.max(1, qty + +t.dataset.q));
    else if ("add" in t.dataset) {
      addLine(
        it.n,
        it.p[opt][0],
        [...ad].map((i) => M.addons[i]?.name).filter(Boolean),
        qty,
      );
      return d.close();
    } else return;
    draw();
  };
  draw();
  d.showModal();
}

/* ---------- cart & checkout ---------- */
function updatePaymentSummary() {
  const box = $("#payment-summary");
  if (!box) return;
  const totalAmount = peso(sum());
  const via = paymentProvider ? ` via ${esc(paymentProvider)}` : "";
  box.innerHTML = `<span>Amount to pay${via}</span><strong>${totalAmount}</strong><small>Send exact total, upload a clear screenshot, and verify the reference number.</small>`;
}
function drawCart() {
  $("#lines").innerHTML = cart.length
    ? cart
        .map(
          (
            l,
            i,
          ) => `<div class="line"><div class="line-name"><b>${esc(l.name)}</b><small>${esc(l.variant)}${l.addons.length ? " + " + esc(l.addons.join(", ")) : ""}</small></div>
    <div class="step"><button type="button" data-i="${i}" data-d="-1" aria-label="Less">−</button><span>${l.qty}</span><button type="button" data-i="${i}" data-d="1" aria-label="More">+</button></div><b class="line-price">${peso(unit(l) * l.qty)}</b></div>`,
        )
        .join("")
    : '<p class="muted">Nothing here yet. Pick a drink from the menu.</p>';
  $("#ct").textContent = peso(sum());
  $("#place").disabled = !cart.length;
  updateClosedNotice();
  updatePaymentSummary();
}
$("#lines").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const idx = Number(b.dataset.i);
  const l = cart[idx];
  if (!l) return;
  l.qty += +b.dataset.d;
  if (l.qty < 1) cart.splice(idx, 1);
  save();
  drawCart();
  if (!cart.length) $("#cartDlg").close();
};
$("#bar").onclick = () => {
  $("err").textContent = "";
  drawCart();
  $("#cartDlg").showModal();
};
$("#f-types").onclick = (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  type = b.dataset.v;
  document
    .querySelectorAll("#f-types .chip")
    .forEach((c) => c.classList.toggle("on", c === b));
  $("#tblWrap").style.display = type === "Dine-in" ? "" : "none";
};
$("#f-name").value = localStorage.getItem("silongName") || "";

$("#place").onclick = async () => {
  const name = $("f-name").value.trim();
  const phoneVal = $("f-phone").value.trim();
  const tableVal = $("f-table").value.trim();
  const referenceNumber = $("f-reference").value.replace(/[\s\-]/g, "").trim();
  $("err").textContent = "";
  if (!name) {
    $("err").textContent = "Please enter your name.";
    return $("f-name").focus();
  }
  if (phoneVal && phoneVal.replace(/\D/g, "").length < 7) {
    $("err").textContent = "Enter a valid mobile number (or leave it blank).";
    return $("f-phone").focus();
  }
  if (type === "Dine-in" && !tableVal) {
    $("err").textContent = "Please enter your table number (or Counter).";
    return $("f-table").focus();
  }
  if (paymentMethod !== "Cash") {
    if (!paymentProvider) {
      $("err").textContent = "Please select a payment provider.";
      return $("payment-providers").querySelector(".chip")?.focus();
    }
    const rule = PAYMENT_PROVIDER_RULES[paymentProvider];
    if (!referenceNumber) {
      $("err").textContent = "Please enter the payment reference number.";
      return $("f-reference").focus();
    }
    if (!rule.regex.test(referenceNumber)) {
      $("err").textContent = rule.help;
      return $("f-reference").focus();
    }
    if (!receiptFile) {
      $("err").textContent = "Please attach a photo of the payment receipt.";
      return $("f-receipt").focus();
    }
  }
  const placeButton = $("place");
  if (placeButton.disabled) return;
  unlockAudio();
  placeButton.disabled = true;
  placeButton.textContent = "Placing order...";
  placeButton.setAttribute("aria-busy", "true");
  const cartSnapshot = cart.map((l) => ({
    name: l.name,
    variant: l.variant,
    addons: (l.addons || []).join(", "),
    qty: l.qty,
    unit_price: unit(l),
  }));
  const notesVal = $("f-notes").value.trim();
  const body = {
    customer: name,
    phone: phoneVal,
    type,
    table: type === "Dine-in" ? tableVal : "",
    notes: notesVal,
    items: cart,
    paymentMethod,
    paymentProvider: paymentMethod === "Cash" ? null : paymentProvider,
    referenceNumber: paymentMethod === "Cash" ? null : referenceNumber,
    receiptUrl: paymentMethod === "Cash" ? null : "",
    receiptHash: paymentMethod === "Cash" ? null : "",
    ocrVerified: false,
  };
  try {
    if (paymentMethod !== "Cash") {
      body.receiptHash = await (receiptHashPromise || sha256File(receiptFile));
      body.receiptUrl = await (receiptUploadPromise || uploadReceipt(receiptFile));
      if (!body.receiptUrl) throw new Error("Receipt upload could not complete. Please try again.");
      await (receiptOcrPromise || Promise.resolve("")).catch(() => "");
      body.ocrVerified = receiptOcrVerified;
    }
    let o;
    if (demo) {
      const n = (+localStorage.getItem("silongDemoNo") || 0) + 1;
      localStorage.setItem("silongDemoNo", n);
      o = { id: "demo" + n, order_no: String(n).padStart(3, "0"), total: sum(), created_at: new Date().toISOString(), at: Date.now() };
    } else {
      const r = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (r.status === 400 && /no longer available/i.test(j.error || "")) {
          await refreshMenu(true);
          drawCart();
        }
        throw new Error(j.error || "Could not place your order. Please try again.");
      }
      o = j;
    }
    const createdAt = o.created_at || new Date().toISOString();
    localStorage.setItem("silongName", name);
    localStorage.setItem(
      "silongOrder",
      JSON.stringify({
        id: o.id,
        no: o.order_no,
        total: o.total,
        name,
        type,
        table_no: type === "Dine-in" ? tableVal : "",
        notes: notesVal,
        payment_method: paymentMethod,
        payment_provider: paymentMethod === "Cash" ? null : paymentProvider,
        reference_number: paymentMethod === "Cash" ? null : referenceNumber,
        ocr_verified: paymentMethod !== "Cash" && body.ocrVerified,
        created_at: createdAt,
        items: cartSnapshot,
        at: o.at || Date.now(),
      }),
    );
    poll.last = "new";
    lastNotifiedKey = `${o.id}:new`;
    applyOrderUpdate({
      id: o.id,
      order_no: o.order_no,
      status: "new",
      type,
      table_no: type === "Dine-in" ? tableVal : "",
      notes: notesVal,
      payment_method: paymentMethod,
      payment_provider: paymentMethod === "Cash" ? null : paymentProvider,
      reference_number: paymentMethod === "Cash" ? null : referenceNumber,
      ocr_verified: paymentMethod !== "Cash" && body.ocrVerified,
      total: o.total,
      customer: name,
      created_at: createdAt,
      items: cartSnapshot,
    });
    cart = [];
    save();
    $("f-notes").value = "";
    clearReceiptSelection();
    $("cartDlg").close();
    $("doneDlg").showModal();
    connectCustomerEvents(true);
    clearTimeout(poll.t);
    poll.t = setTimeout(() => poll(false), 800);
  } catch (e) {
    $("err").textContent = e.message || "Could not place your order. Check your connection and try again.";
  } finally {
    placeButton.disabled = false;
    placeButton.textContent = "Place order";
    placeButton.removeAttribute("aria-busy");
  }
};

/* ---------- order tracking & real-time sync ---------- */
const LBL = {
  new: "Order received",
  preparing: "Being brewed",
  ready: "Ready! Please pick it up",
  done: "Served",
  cancelled: "Cancelled",
};
const HINT = {
  new: "Waiting for barista",
  preparing: "Handcrafted now",
  ready: "Ready at the counter",
  done: "Thank you!",
};
const KICKER = {
  new: "Salamat! Your order number is",
  preparing: "Your drink is being handcrafted",
  ready: "Ready for pickup!",
  done: "Salamat! Enjoy your drink",
  cancelled: "Order cancelled",
};
function getStoredOrder() {
  try {
    return JSON.parse(localStorage.getItem("silongOrder") || "null");
  } catch (_) {
    return null;
  }
}
function updateLiveBadge(connected) {
  const pill = $("#d-live");
  if (!pill) return;
  pill.classList.toggle("reconnecting", !connected);
  const label = pill.querySelector("span:last-child");
  if (label) label.textContent = connected ? "Live updates" : "Reconnecting…";
}
function printHtmlWithFallback(html) {
  let w = null;
  try {
    w = window.open("", "_blank", "width=380,height=660");
  } catch (_) {}
  if (w) {
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
    return;
  }
  const frame = document.createElement("iframe");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.setAttribute("aria-hidden", "true");
  document.body.appendChild(frame);
  const doc = frame.contentWindow?.document;
  if (!doc) {
    frame.remove();
    toast("Your browser blocked printing. Try screenshot instead.", "warn");
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    } catch (_) {
      toast("Could not open print dialog.", "warn");
    }
    setTimeout(() => frame.remove(), 2000);
  }, 250);
}
function buildCustomerReceiptHtml(j) {
  const orderedAt = j.created_at
    ? new Date(j.created_at).toLocaleString("en-PH", {
        timeZone: "Asia/Manila",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : new Date().toLocaleString("en-PH", {
        timeZone: "Asia/Manila",
        dateStyle: "medium",
        timeStyle: "short",
      });
  const payment = j.payment_method || "Cash";
  const paymentText =
    payment === "Cash"
      ? "Cash (Pay at counter)"
      : `${esc(payment)}${j.payment_provider ? ` · ${esc(j.payment_provider)}` : ""}`;
  const itemsHtml = (j.items || [])
    .map(
      (it) =>
        `<tr><td class="qty">${Number(it.qty) || 1}×</td><td><b>${esc(it.name)}</b><small>${esc(it.variant || "")}${it.addons ? " + " + esc(it.addons) : ""}</small></td><td class="amt">${peso((Number(it.qty) || 1) * (Number(it.unit_price) || 0))}</td></tr>`,
    )
    .join("");
  const logoSvg = `<svg viewBox="0 0 100 70" width="74" height="52" fill="none" stroke="#243326" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-label="Silong Café logo"><path d="M6 40 50 4l44 36"/><path d="M38 28h24v8a12 12 0 0 1-24 0zM62 30h4a4 4 0 0 1 0 9h-4"/><path d="M50 24c-3-4 3-6 0-10" stroke="#b8863b"/></svg>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Silong Café Order Slip #${esc(j.order_no)}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f6ead6;color:#4a3022;font:14px/1.4 Georgia,serif}.slip{width:84mm;max-width:100%;margin:0 auto;background:#fffaf0;padding:10mm 7mm}.brand{text-align:center;border-bottom:2px solid #b8863b;padding-bottom:8px}.brand svg{display:block;margin:0 auto 2px}.brand h1{margin:0;font:700 22px Cinzel,Georgia,serif;letter-spacing:.18em;color:#243326}.brand p{margin:2px 0;color:#b8863b;font-size:11px;letter-spacing:.28em}.brand .tagline{color:#c4703d;font-size:12px;letter-spacing:normal;font-style:italic}.meta{font-size:12px;padding:8px 0;border-bottom:1px dashed #dcc9a6}.no{font:700 24px Cinzel,Georgia,serif;color:#243326}table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px dashed #dcc9a6;vertical-align:top}td.qty{width:28px;font-weight:bold;color:#243326}td.amt{text-align:right;white-space:nowrap;font-weight:bold}td small{display:block;color:#7a5c48;font-size:11px}.notes{margin:8px 0;padding:6px 8px;background:#fff1d6;border-radius:6px;font-size:12px}.tot{display:flex;justify-content:space-between;font:700 17px Cinzel,Georgia,serif;color:#243326;padding:9px 0;border-top:2px solid #b8863b;margin-top:6px}.foot{text-align:center;font-size:11px;color:#7a5c48;margin-top:10px}@media print{@page{size:84mm auto;margin:0}body{background:#fff}.slip{padding:7mm 6mm}}
  </style></head><body><article class="slip"><header class="brand">${logoSvg}<h1>SILONG</h1><p>CAFÉ · KANLUNGAN MULA SA PAGOD</p><p class="tagline">Every sip feels like rest.</p></header><div class="meta"><div class="no">Order #${esc(j.order_no)}</div><div>${esc(orderedAt)} (PHT)</div><div><b>${esc(j.customer)}</b> · ${esc(j.type || "Dine-in")}${j.table_no ? " · Table " + esc(j.table_no) : ""}</div><div><b>Payment:</b> ${paymentText}${j.reference_number ? ` · Ref: <b>${esc(j.reference_number)}</b>` : ""}</div></div><table>${itemsHtml}</table>${j.notes ? `<div class="notes"><b>Note:</b> ${esc(j.notes)}</div>` : ""}<div class="tot"><span>TOTAL</span><span>${peso(j.total)}</span></div><footer class="foot">Made with care, served from the Silong.<br>Customer Order Slip · Not an Official BIR Receipt</footer></article></body></html>`;
}
function renderOrderSummary(j) {
  const box = $("#d-items");
  const printBtn = $("#printCustomerReceipt");
  if (!box) return;
  const items = Array.isArray(j.items) && j.items.length ? j.items : lastTrackedOrderData?.items || [];
  if (!items.length) {
    box.hidden = true;
    box.innerHTML = "";
    if (printBtn) printBtn.hidden = true;
    return;
  }
  const timeLabel = j.created_at
    ? new Date(j.created_at).toLocaleString("en-PH", {
        timeZone: "Asia/Manila",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";
  const metaLeft = `${esc(j.type || "Dine-in")}${j.table_no ? " · Table " + esc(j.table_no) : ""}`;
  const payment = j.payment_method || "Cash";
  const metaRight =
    payment === "Cash"
      ? "Cash (Counter)"
      : `${esc(payment)}${j.payment_provider ? ` (${esc(j.payment_provider)})` : ""}`;
  const rows = items
    .map(
      (it) =>
        `<li><span><b>${Number(it.qty) || 1}×</b> ${esc(it.name)}<small>${esc(it.variant || "")}${it.addons ? " + " + esc(it.addons) : ""}</small></span><span>${peso((Number(it.qty) || 1) * (Number(it.unit_price) || 0))}</span></li>`,
    )
    .join("");
  const refLine = j.reference_number
    ? `<div class="order-summary-ref">Ref #: <code>${esc(j.reference_number)}</code>${j.ocr_verified ? " · ✓ Verified" : ""}</div>`
    : "";
  const notesLine = j.notes
    ? `<div class="order-summary-notes">📝 ${esc(j.notes)}</div>`
    : "";
  const slipLogo = `<svg viewBox="0 0 100 70" fill="none" stroke="#243326" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 40 50 4l44 36"/><path d="M38 28h24v8a12 12 0 0 1-24 0zM62 30h4a4 4 0 0 1 0 9h-4"/><path d="M50 24c-3-4 3-6 0-10" stroke="#b8863b"/></svg>`;
  box.innerHTML = `
    <div class="order-summary-brand">${slipLogo}<div><strong>SILONG CAFÉ</strong><small>Kanlungan mula sa pagod.</small></div></div>
    <div class="order-summary-head"><strong>Order Slip #${esc(j.order_no)}</strong>${timeLabel ? `<span>${esc(timeLabel)}</span>` : ""}</div>
    <div class="order-summary-meta"><span>${metaLeft}</span><span>${metaRight}</span></div>
    ${refLine}
    <ul>${rows}</ul>
    ${notesLine}
    <div class="order-summary-total"><span>Total</span><span>${peso(j.total)}</span></div>
  `;
  box.hidden = false;
  if (printBtn) printBtn.hidden = false;
}
function applyOrderUpdate(raw, show = false) {
  if (!raw || !raw.status) return;
  const stored = getStoredOrder();
  const merged = {
    ...(lastTrackedOrderData || {}),
    ...(stored
      ? {
          id: stored.id,
          order_no: stored.no,
          total: stored.total,
          customer: stored.name,
          type: stored.type,
          table_no: stored.table_no,
          notes: stored.notes,
          payment_method: stored.payment_method,
          payment_provider: stored.payment_provider,
          reference_number: stored.reference_number,
          ocr_verified: stored.ocr_verified,
          created_at: stored.created_at,
          items: stored.items,
        }
      : {}),
    ...raw,
  };
  if (!Array.isArray(raw.items) || !raw.items.length) {
    merged.items = lastTrackedOrderData?.items || stored?.items || [];
  }
  lastTrackedOrderData = merged;

  const j = merged;
  const statusKey = j.status;
  $("#dn").textContent = "#" + j.order_no;
  const kickerEl = $("#d-kicker");
  if (kickerEl) kickerEl.textContent = KICKER[statusKey] || KICKER.new;

  $("#dm").textContent =
    statusKey === "cancelled"
      ? j.cancel_reason
        ? `Cancelled: ${j.cancel_reason}. Please ask our staff if you need help.`
        : "This order was cancelled. Please ask the staff."
      : `${LBL[statusKey] || statusKey} · Total ${peso(j.total)}. We’ll call “${j.customer}”.`;

  const stepsEl = $("#ds");
  stepsEl.classList.toggle("is-cancelled", statusKey === "cancelled");
  if (statusKey === "cancelled") {
    stepsEl.innerHTML = [
      ["📝", "Received", false],
      ["☕", "Brewing", false],
      ["🛎", "Ready", false],
      ["✕", "Cancelled", true],
    ]
      .map(
        ([e, s, active]) =>
          `<div class="${active ? "on now" : ""}"><span>${e}</span>${s}</div>`,
      )
      .join("");
  } else {
    const idx = ["new", "preparing", "ready", "done"].indexOf(statusKey);
    stepsEl.innerHTML = [
      ["📝", "Received"],
      ["☕", "Brewing"],
      ["🛎", "Ready"],
      ["✨", "Served"],
    ]
      .map(
        ([e, s], i) =>
          `<div class="${i <= idx ? "on" : ""} ${i === idx ? "now" : ""}"><span>${e}</span>${s}</div>`,
      )
      .join("");
  }

  renderOrderSummary(j);
  updateNotifyButton(statusKey);

  const t = $("#track");
  t.hidden = false;
  t.className = "track is-" + statusKey;
  const hint =
    statusKey === "cancelled"
      ? j.cancel_reason || "Please ask our staff"
      : HINT[statusKey] || "";
  t.innerHTML = `<span class="track-dot" aria-hidden="true"></span><span>Order #${esc(j.order_no)} · ${esc(LBL[statusKey] || statusKey)}</span>${hint ? `<span class="track-hint">${esc(hint)}</span>` : ""}`;

  if (statusKey === "ready") document.title = `🛎 Ready! #${j.order_no} — Silong Café`;
  else if (statusKey === "preparing") document.title = `☕ Brewing #${j.order_no} — Silong Café`;
  else if (statusKey === "new") document.title = `Order #${j.order_no} — Silong Café`;
  else document.title = "Silong Café — Order";

  if (show) $("#doneDlg").showModal();

  const transitionKey = `${j.id}:${statusKey}`;
  if (poll.last && poll.last !== statusKey && lastNotifiedKey !== transitionKey) {
    lastNotifiedKey = transitionKey;
    if (statusKey === "preparing") {
      toast(`Barista started brewing order #${j.order_no}!`, "info");
      chime("preparing");
      sendDesktopNotification(
        `Order #${j.order_no} is brewing`,
        "Our barista has started preparing your Silong Café order.",
      );
    } else if (statusKey === "ready") {
      toast(`Order #${j.order_no} is ready for pickup!`, "ready");
      chime("ready");
      sendDesktopNotification(
        `Order #${j.order_no} is ready!`,
        `Please pick up your order at the counter, ${j.customer}.`,
      );
    } else if (statusKey === "cancelled") {
      toast(
        `Order #${j.order_no} was cancelled${j.cancel_reason ? `: ${j.cancel_reason}` : ""}`,
        "warn",
      );
      chime("cancelled");
      sendDesktopNotification(
        `Order #${j.order_no} cancelled`,
        j.cancel_reason || "Please ask our staff for details.",
      );
    }
  }
  poll.last = statusKey;

  if (["done", "cancelled"].includes(statusKey)) {
    localStorage.removeItem("silongOrder");
    clearTimeout(poll.hideTimer);
    poll.hideTimer = setTimeout(() => {
      t.hidden = true;
      document.title = "Silong Café — Order";
    }, 12000);
    if (customerSseOrderId) connectCustomerEvents(true);
  }
}
async function status(o) {
  if (String(o.id).startsWith("demo")) {
    const s = (Date.now() - o.at) / 1000;
    return {
      id: o.id,
      status: s < 10 ? "new" : s < 30 ? "preparing" : s < 90 ? "ready" : "done",
      order_no: o.no,
      total: o.total,
      customer: o.name,
    };
  }
  const r = await fetch("/api/orders/" + o.id, { cache: "no-store" });
  if (r.status === 404) {
    const err = new Error("Order not found");
    err.notFound = true;
    throw err;
  }
  if (!r.ok) throw new Error("Status fetch failed");
  return r.json();
}
async function poll(show = false) {
  const o = getStoredOrder();
  if (!o) return;
  try {
    const j = await status(o);
    applyOrderUpdate(j, show);
    if (["done", "cancelled"].includes(j.status)) return;
  } catch (err) {
    if (err && err.notFound) {
      localStorage.removeItem("silongOrder");
      lastTrackedOrderData = null;
      poll.last = null;
      $("#track").hidden = true;
      document.title = "Silong Café — Order";
      toast("Previous order tracking session has ended.", "info");
      return;
    }
  }
  clearTimeout(poll.t);
  if (!customerSseConnected || customerServerless || String(o.id).startsWith("demo")) {
    poll.t = setTimeout(() => poll(false), 4000);
  }
}
$("#track").onclick = () => {
  unlockAudio();
  $("#doneDlg").showModal();
};
if ($("#printCustomerReceipt")) {
  $("#printCustomerReceipt").onclick = () => {
    if (!lastTrackedOrderData) return;
    printHtmlWithFallback(buildCustomerReceiptHtml(lastTrackedOrderData));
  };
}
if ($("#notifyBtn")) {
  $("#notifyBtn").onclick = async () => {
    unlockAudio();
    if (!("Notification" in window)) return;
    try {
      const perm = await Notification.requestPermission();
      updateNotifyButton();
      if (perm === "granted") {
        toast("We’ll notify you as soon as your order is ready!", "info");
      } else {
        toast("Pop-up alerts were declined. Keep this tab open for live sound & banner updates.", "info");
      }
    } catch (_) {
      toast("Keep this tab open for live sound & banner updates.", "info");
    }
  };
}

/* ---------- admin sign in (credentials required) ---------- */
$("#adminSignin").onclick = () => {
  $("adminErr").textContent = "";
  $("adminPass").value = "";
  $("adminPass").type = "password";
  $("toggleAdminPass").setAttribute("aria-pressed", "false");
  $("toggleAdminPass").setAttribute("aria-label", "Show password");
  $("#adminDlg").showModal();
  $("adminPass").focus();
};
$("#closeAdmin").onclick = () => $("#adminDlg").close();
$("#adminForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#adminErr").textContent = "";
  $("adminSubmit").disabled = true;
  $("adminSubmit").textContent = "Signing in...";
  try {
    const r = await fetch("/api/admin/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: $("adminPass").value.trim() }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || (r.status >= 500 ? "Server error" : "Sign-in failed."));
    window.location.href = "/kitchen";
  } catch (e) {
    $("#adminErr").textContent = e.message;
  }
  $("adminSubmit").disabled = false;
  $("adminSubmit").textContent = "Sign in";
};

const adminPassInput = $("adminPass");
const toggleAdminPassButton = $("toggleAdminPass");
if (adminPassInput && toggleAdminPassButton) {
  toggleAdminPassButton.type = "button";
  toggleAdminPassButton.onclick = () => {
    const show = adminPassInput.type === "password";
    adminPassInput.type = show ? "text" : "password";
    toggleAdminPassButton.setAttribute("aria-pressed", show ? "true" : "false");
    toggleAdminPassButton.setAttribute("aria-label", show ? "Hide password" : "Show password");
    adminPassInput.focus();
  };
}

/* ---------- real-time menu & order SSE ---------- */
async function refreshMenu(notifyRemoved = false) {
  try {
    const r = await fetch("/api/menu", { cache: "no-store", credentials: "same-origin" });
    if (!r.ok) return;
    M = await r.json();
    fillQuickCategories(true);
    renderMenu();
    const removed = [];
    cart = cart.filter((line) => {
      const item = find(line.name);
      const ok = !!item && item.p.some((option) => option[0] === line.variant);
      if (!ok) removed.push(line.name);
      return ok;
    });
    save();
    if (notifyRemoved && removed.length) {
      const unique = [...new Set(removed)];
      toast(`Removed unavailable item(s): ${unique.join(", ")}`, "warn");
    }
  } catch (_) {}
}

function connectCustomerEvents(force = false) {
  if (typeof window.EventSource !== "function") {
    updateLiveBadge(false);
    return;
  }
  const stored = getStoredOrder();
  const orderId =
    stored && !String(stored.id).startsWith("demo") ? Number(stored.id) || 0 : 0;
  if (!force && customerSse && customerSseOrderId === orderId) return;
  if (customerSse) {
    customerSse.close();
    customerSse = null;
  }
  customerSseOrderId = orderId;
  customerSseConnected = false;
  updateLiveBadge(false);

  const es = new EventSource("/api/events" + (orderId ? `?orderId=${orderId}` : ""));
  customerSse = es;

  es.addEventListener("open", () => {
    customerSseConnected = true;
    updateLiveBadge(true);
    refreshMenu(false);
    if (getStoredOrder()) poll(false);
  });
  es.addEventListener("connected", (event) => {
    customerSseConnected = true;
    try {
      const info = JSON.parse(event.data || "{}");
      customerServerless = !!info.serverless;
      if (customerServerless && getStoredOrder()) {
        clearTimeout(poll.t);
        poll.t = setTimeout(() => poll(false), 4000);
      }
    } catch (_) {}
    updateLiveBadge(true);
  });
  es.addEventListener("menu:updated", () => {
    refreshMenu(true);
  });
  es.addEventListener("order:updated", (event) => {
    try {
      const payload = JSON.parse(event.data || "{}");
      const current = getStoredOrder();
      if (current && Number(payload.id) === Number(current.id)) {
        applyOrderUpdate(payload, false);
      }
    } catch (_) {}
  });
  es.onerror = () => {
    customerSseConnected = false;
    updateLiveBadge(false);
    if (getStoredOrder()) {
      clearTimeout(poll.t);
      poll.t = setTimeout(() => poll(false), 4000);
    }
  };
}

if ($("#backTop")) {
  $("#backTop").onclick = () => window.scrollTo({ top: 0, behavior: "smooth" });
  window.addEventListener(
    "scroll",
    () => {
      $("#backTop").hidden = window.scrollY < 360;
    },
    { passive: true },
  );
}
["pointerdown", "keydown"].forEach((ev) =>
  window.addEventListener(ev, unlockAudio, { once: true, passive: true }),
);

/* ---------- start ---------- */
async function init() {
  if (new URLSearchParams(window.location.search).get("preview") === "1") {
    document.body.classList.add("is-customer-preview");
  }
  try {
    const r = await fetch("/api/menu", { cache: "no-store" });
    if (!r.ok) throw new Error("Failed to load menu");
    M = await r.json();
  } catch (e) {
    $("#menu").innerHTML =
      '<div class="none">Can’t reach the café server right now.<br><button type="button" class="btn ghost empty-action-btn" id="retryMenu">Try again</button></div>';
    const retryBtn = $("#retryMenu");
    if (retryBtn) retryBtn.onclick = init;
    hours();
    return;
  }
  $("#qc").innerHTML = M.categories
    .map((c, i) => `<option value="${i}">${esc(c.name)}</option>`)
    .join("");
  $("#qq").innerHTML = [1, 2, 3, 4, 5, 6]
    .map((n) => `<option>${n}</option>`)
    .join("");
  fillQuickCategories(false);
  renderMenu();
  drawBar();
  hours();
  if (!init.timersStarted) {
    init.timersStarted = true;
    setInterval(hours, 60000);
    setInterval(() => {
      if (!customerSseConnected) refreshMenu(false);
    }, 15000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        refreshMenu(false);
        if (getStoredOrder()) poll(false);
        if (!customerSse || customerSse.readyState === 2) connectCustomerEvents(true);
      }
    });
    window.addEventListener("offline", () => {
      updateLiveBadge(false);
      toast("You’re offline. Check your connection.", "warn");
    });
    window.addEventListener("online", () => {
      toast("Connection restored.", "info");
      refreshMenu(false);
      if (getStoredOrder()) poll(false);
      connectCustomerEvents(true);
    });
  }
  if (new URLSearchParams(window.location.search).get("admin") === "1") {
    $("adminErr").textContent = "";
    $("adminDlg").showModal();
    $("adminPass").focus();
  }
  cart = cart.filter((line) => {
    const item = find(line.name);
    return !!item && item.p.some((option) => option[0] === line.variant);
  });
  save();

  poll(false);
  connectCustomerEvents(true);
}
init();

function setActiveTab(id) {
  let activeLink = null;
  document.querySelectorAll(".tabs a").forEach((a) => {
    const active = a.hash === "#" + id;
    a.classList.toggle("on", active);
    if (active) activeLink = a;
  });
  if (activeLink) {
    const tabs = $("#tabs");
    const left = activeLink.offsetLeft;
    const right = left + activeLink.offsetWidth;
    if (left < tabs.scrollLeft) tabs.scrollLeft = left;
    else if (right > tabs.scrollLeft + tabs.clientWidth)
      tabs.scrollLeft = right - tabs.clientWidth;
  }
}

function updateActiveCategory() {
  const sections = [...document.querySelectorAll("section.cat")];
  if (!sections.length) return;
  const marker = window.innerHeight * 0.35;
  let active = sections[0];
  for (const section of sections) {
    if (section.getBoundingClientRect().top <= marker) active = section;
  }
  const atBottom =
    window.scrollY + window.innerHeight >=
    document.documentElement.scrollHeight - 4;
  if (atBottom) active = sections[sections.length - 1];
  setActiveTab(active.id);
}

function setUploadStatus(text, tone = "") {
  const el = $("upload-status");
  if (!el) return;
  el.textContent = text;
  el.className = tone ? `muted is-${tone}` : "muted";
}

function clearReceiptSelection() {
  receiptFile = null;
  receiptHashPromise = null;
  receiptUploadPromise = null;
  receiptOcrPromise = null;
  receiptOcrVerified = false;
  lastScannedReceiptText = "";
  const input = $("f-receipt");
  if (input) input.value = "";
  const refInput = $("f-reference");
  if (refInput) refInput.value = "";
  const preview = $("receipt-preview");
  if (preview) {
    if (preview.dataset.objectUrl) {
      try { URL.revokeObjectURL(preview.dataset.objectUrl); } catch (_) {}
      delete preview.dataset.objectUrl;
    }
    preview.hidden = false;
    preview.removeAttribute("src");
  }
  const fallback = $("receipt-preview-fallback");
  if (fallback) fallback.hidden = true;
  const wrap = $("receipt-preview-wrap");
  if (wrap) wrap.hidden = true;
  const fileName = $("receipt-file-name");
  if (fileName) fileName.textContent = "";
  setUploadStatus("");
  updateReferenceRules();
}

let lastCheckedPair = "";
async function checkDuplicateReceiptProactively() {
  const referenceNumber = $("f-reference").value.replace(/[\s\-]/g, "").trim().toUpperCase();
  const rule = PAYMENT_PROVIDER_RULES[paymentProvider];
  if (!receiptFile || !receiptHashPromise || !rule || !rule.regex.test(referenceNumber)) return;
  try {
    const hash = await receiptHashPromise;
    if (!hash) return;
    const key = `${referenceNumber}:${hash}`;
    if (lastCheckedPair === key) return;
    lastCheckedPair = key;
    const r = await fetch("/api/orders/check-receipt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ referenceNumber, receiptHash: hash }),
    });
    if (r.status === 409) {
      const data = await r.json().catch(() => ({}));
      const msg = data.error || "This receipt or reference number has already been used.";
      setUploadStatus(msg, "error");
      $("err").textContent = msg;
    } else if (r.ok && $("err").textContent.includes("already been used")) {
      $("err").textContent = "";
    }
  } catch (_) {}
}

function updateReferenceRules(autoFilled = false) {
  const rule = PAYMENT_PROVIDER_RULES[paymentProvider];
  if (!rule) {
    $("reference-help").textContent = "Select a provider to see the required reference format";
    $("reference-count").textContent = "0 characters";
    return;
  }
  const input = $("f-reference");
  input.value = input.value.replace(/[\s-]/g, "");
  input.setAttribute("maxlength", rule.max);
  input.setAttribute("inputmode", rule.numeric ? "numeric" : "text");
  $("reference-count").textContent = `${input.value.length} / ${rule.max} characters`;
  $("reference-help").textContent = autoFilled
    ? `${paymentProvider}: ${rule.numeric ? "13 digits required" : `${rule.min} to ${rule.max} alphanumeric characters required`} · Auto-filled from receipt`
    : `${paymentProvider}: ${rule.help}`;
}

function renderPaymentProviders() {
  const providers = paymentMethod === "E-Wallet"
    ? ["GCash", "Maya", "MariBank", "GrabPay"]
    : ["BDO", "BPI", "UnionBank", "Metrobank", "GoTyme"];
  $("#payment-providers").innerHTML = providers
    .map((provider) => `<button type="button" class="chip ${provider === paymentProvider ? "on" : ""}" data-provider="${provider}">${provider}</button>`)
    .join("");
  updatePaymentSummary();
  updateReferenceRules();
}

$("#payment-types").onclick = (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  const nextMethod = b.dataset.payment;
  if (nextMethod !== paymentMethod) {
    paymentProvider = "";
    receiptOcrVerified = false;
  }
  paymentMethod = nextMethod;
  document
    .querySelectorAll("#payment-types .chip")
    .forEach((c) => c.classList.toggle("on", c === b));
  $("#provider-payment").hidden = paymentMethod === "Cash";
  if (paymentMethod === "Cash") {
    clearReceiptSelection();
    $("err").textContent = "";
  }
  renderPaymentProviders();
};

$("#payment-providers").onclick = (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  paymentProvider = b.dataset.provider;
  document
    .querySelectorAll("#payment-providers .chip")
    .forEach((c) => c.classList.toggle("on", c === b));
  updatePaymentSummary();
  if (lastScannedReceiptText) {
    const extracted = extractReferenceFromText(lastScannedReceiptText, paymentProvider);
    if (extracted) {
      const input = $("f-reference");
      input.value = extracted;
      receiptOcrVerified = true;
      updateReferenceRules(true);
      setUploadStatus(`${paymentProvider}: reference auto-filled and verified.`, "ok");
      checkDuplicateReceiptProactively();
      return;
    }
    receiptOcrVerified = false;
  }
  updateReferenceRules();
  checkDuplicateReceiptProactively();
};

$("#f-reference").oninput = (e) => {
  e.target.value = e.target.value.replace(/[\s-]/g, "").toUpperCase();
  updateReferenceRules();
};
$("#f-reference").onchange = () => checkDuplicateReceiptProactively();

if ($("#clear-receipt")) {
  $("#clear-receipt").onclick = () => {
    clearReceiptSelection();
    $("err").textContent = "";
  };
}

$("f-receipt").onchange = (e) => {
  const file = e.target.files?.[0] || null;
  clearReceiptSelection();
  if (!file) return;
  const isImage = !file.type || file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(file.name || "");
  if (!isImage) {
    setUploadStatus("Please choose an image file (PNG, JPG, WebP).", "error");
    $("err").textContent = "Receipt must be an image file.";
    return;
  }
  if (file.size > 15 * 1024 * 1024) {
    setUploadStatus("Photo is larger than 15 MB. Please upload a smaller screenshot.", "error");
    $("err").textContent = "Receipt photo must be under 15 MB.";
    return;
  }
  receiptFile = file;
  $("err").textContent = "";
  const preview = $("receipt-preview");
  const fallback = $("receipt-preview-fallback");
  const wrap = $("receipt-preview-wrap");
  const objectUrl = URL.createObjectURL(receiptFile);
  preview.dataset.objectUrl = objectUrl;
  preview.hidden = false;
  if (fallback) fallback.hidden = true;
  preview.onerror = () => {
    preview.hidden = true;
    if (fallback) fallback.hidden = false;
  };
  preview.src = objectUrl;
  if ($("#receipt-file-name")) {
    $("#receipt-file-name").textContent = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
  }
  if (wrap) wrap.hidden = false;
  setUploadStatus("Preparing receipt…");
  receiptHashPromise = sha256File(receiptFile);
  receiptUploadPromise = uploadReceipt(receiptFile).catch((error) => {
    setUploadStatus(error.message || "Could not upload receipt photo.", "error");
    return null;
  });
  receiptOcrPromise = scanReceipt(receiptFile).finally(() => checkDuplicateReceiptProactively());
};

async function prepareReceiptOcrImages(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(2.5, Math.max(1, 1800 / Math.max(1, bitmap.width)));
  const makeCanvas = (sx, sy, sw, sh) => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const len = image.data.length;
    let lumaSum = 0;
    for (let i = 0; i < len; i += 4) {
      lumaSum += image.data[i] * 0.299 + image.data[i + 1] * 0.587 + image.data[i + 2] * 0.114;
    }
    const darkBg = lumaSum / Math.max(1, len / 4) < 120;
    const contrast = 1.4;
    for (let i = 0; i < len; i += 4) {
      const gray = image.data[i] * 0.299 + image.data[i + 1] * 0.587 + image.data[i + 2] * 0.114;
      let contrasted = Math.max(0, Math.min(255, (gray - 128) * contrast + 128));
      if (darkBg) contrasted = 255 - contrasted;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = contrasted;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  };

  const full = makeCanvas(0, 0, bitmap.width, bitmap.height);
  const cropTop = Math.round(bitmap.height * 0.35);
  const crop = makeCanvas(0, cropTop, bitmap.width, bitmap.height - cropTop);
  if (bitmap.close) bitmap.close();
  return [full, crop];
}

const PROVIDER_PATTERNS = [
  { name: "BDO", method: "Bank Transfer", regex: /\bBDO\b|BDO\s*ONLINE|BDO\s*PAY|BDO\s*UNIBANK|BANCO\s*DE\s*ORO/ },
  { name: "BPI", method: "Bank Transfer", regex: /\bBPI\b|BPI\s*MOBILE|VYBE\s*BY\s*BPI|BANK\s*OF\s*THE\s*PHILIPPINE/ },
  { name: "UnionBank", method: "Bank Transfer", regex: /UNIONBANK|UNION\s*BANK|\bUBP\b/ },
  { name: "Metrobank", method: "Bank Transfer", regex: /METROBANK|METRO\s*BANK/ },
  { name: "GoTyme", method: "Bank Transfer", regex: /GOTYME|GO\s*TYME/ },
  { name: "GCash", method: "E-Wallet", regex: /\bGCASH\b|EXPRESS\s*SEND/ },
  { name: "Maya", method: "E-Wallet", regex: /PAYMAYA|\bMAYA\b/ },
  { name: "MariBank", method: "E-Wallet", regex: /MARIBANK|MARI\s*BANK|SEABANK|SEA\s*BANK/ },
  { name: "GrabPay", method: "E-Wallet", regex: /GRABPAY|GRAB\s*PAY/ },
];

function detectReceiptProvider(text) {
  const normalized = String(text || "").toUpperCase();
  const hits = [];
  for (const p of PROVIDER_PATTERNS) {
    const m = p.regex.exec(normalized);
    if (m) hits.push({ ...p, index: m.index });
  }
  if (!hits.length) return paymentProvider;
  hits.sort((a, b) => {
    const aSameMethod = a.method === paymentMethod ? 0 : 1;
    const bSameMethod = b.method === paymentMethod ? 0 : 1;
    if (Math.abs(a.index - b.index) <= 40 && aSameMethod !== bSameMethod) {
      return aSameMethod - bSameMethod;
    }
    return a.index - b.index;
  });
  return hits[0].name;
}

const REF_STOPWORDS = /^(?:TRANSACTION|CONFIRMATION|SUCCESSFUL|COMPLETED|REFERENCE|INSTAPAY|PESONET|TRANSFER|APPROVED|PROCESSING|SILONGCAFE|METROBANK|UNIONBANK|MARIBANK|GRABPAY|ACCOUNTNO|PHONENUMBER|MOBILENUMBER|DATERECEIPT)$/;
const DATE_OR_CURRENCY_RE = /^(?:(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{4,10}|\d{2,4}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2,4}|PHP\d+)$/;
const EXCLUDED_LINE_RE = /\b(?:ACCOUNT\s*NO|ACCT\s*NO|FROM\s*ACCOUNT|TO\s*ACCOUNT|MOBILE\s*NO|PHONE|CARD\s*NO|RECEIPT\s*DATE|DATE\s*&?\s*TIME)\b/;
const TRAILING_LABEL_WORDS_RE = /\b(?:AMOUNT|PHP|PESO|TOTAL|FEE|DATE|TIME|STATUS|SUCCESS|SUCCESSFUL|COMPLETED|FROM|TO|ACCOUNT|SAVINGS|CHECKING|INSTAPAY|PESONET|REMARKS|NOTES)\b.*$/;

function cleanRefCandidate(raw, provider) {
  let s = String(raw || "")
    .toUpperCase()
    .split(/\n/)[0]
    .replace(TRAILING_LABEL_WORDS_RE, "")
    .replace(/^(?:(?:NUMBER|NUM|NO|ID|CODE|REFERENCE|REF|CONFIRMATION|APPROVAL|TRACE)\b[\s.\-:#]*)+/i, "")
    .trim();
  // Trim trailing pure-word noise separated by spaces (e.g. "FT-123456-7890 OK")
  s = s.replace(/\s+[A-Z]{2,}$/, "").trim();
  const cleaned = s.replace(/[^A-Z0-9]/g, "");
  if (!cleaned) return "";
  if (REF_STOPWORDS.test(cleaned)) return "";
  if (DATE_OR_CURRENCY_RE.test(cleaned)) return "";
  if (!/\d/.test(cleaned)) return "";
  if (provider !== "GCash" && /^09\d{9}$|^639\d{9}$/.test(cleaned)) return "";
  return cleaned;
}

function extractReferenceFromText(text, provider) {
  const rule = PAYMENT_PROVIDER_RULES[provider];
  if (!rule) return "";

  const normalized = String(text || "")
    .toUpperCase()
    .replace(/[:.#/|,]+/g, " ")
    .replace(/[ \t]+/g, " ");

  const isValid = (cand) =>
    !!cand &&
    cand.length >= rule.min &&
    cand.length <= rule.max &&
    rule.regex.test(cand) &&
    !REF_STOPWORDS.test(cand) &&
    !DATE_OR_CURRENCY_RE.test(cand) &&
    /\d/.test(cand);

  const suffixWord = "(?:NUMBER|NUM|NO|ID|CODE|REF)";
  const labelCore =
    `(?:(?:UB|INSTAPAY|PESONET|TRANSACTION|TRANS)\\s+(?:(?:REFERENCE|REF)(?:\\s+${suffixWord}\\b)?|${suffixWord}\\b)|ORDER\\s+${suffixWord}\\b|(?:REFERENCE|REF|CONFIRMATION|APPROVAL|TRACE|TXN)(?:\\s+${suffixWord}\\b)?)`;

  const collectLabeled = (regex) => {
    const out = [];
    let match;
    while ((match = regex.exec(normalized)) !== null) {
      const cleaned = cleanRefCandidate(match[1], provider);
      if (isValid(cleaned)) out.push(cleaned);
      for (const part of match[1].trim().split(/\s{2,}/)) {
        const partClean = cleanRefCandidate(part, provider);
        if (isValid(partClean)) out.push(partClean);
      }
    }
    return out;
  };

  // Tier 1a: Same-line labeled references (highest precision)
  const sameLineRegex = new RegExp(
    `\\b${labelCore}[ \\t]+([A-Z0-9][A-Z0-9 _\\-]{5,34}[A-Z0-9])`,
    "g",
  );
  const sameLineHits = collectLabeled(sameLineRegex);
  if (sameLineHits.length) return sameLineHits[0];

  // Tier 1b: Next-line labeled references (e.g. BDO "Reference Number\nFT-20261208-0048291")
  const nextLineRegex = new RegExp(
    `\\b${labelCore}[ \\t]*\\n[ \\t]*([A-Z0-9][A-Z0-9 _\\-]{5,34}[A-Z0-9])`,
    "g",
  );
  const nextLineHits = collectLabeled(nextLineRegex);
  if (nextLineHits.length) return nextLineHits[0];

  // Tier 2: Provider-specific structured patterns (e.g. BDO FT-/OB/BP/IB codes)
  const lines = normalized.split("\n");
  if (provider === "BDO") {
    for (const line of lines) {
      if (EXCLUDED_LINE_RE.test(line)) continue;
      for (const m of line.matchAll(/\b(?:FT|OB|BP|IB|MA[\s_]?PC|BDO)[\s\-_]?[A-Z0-9][A-Z0-9\s\-_]{4,24}[A-Z0-9]\b/g)) {
        const cand = cleanRefCandidate(m[0], provider);
        if (isValid(cand)) return cand;
      }
    }
  }

  // Tier 3: Unlabeled token fallback (skip Account/Mobile/Date lines and require digits)
  const fallbackCandidates = [];
  for (const line of lines) {
    if (EXCLUDED_LINE_RE.test(line)) continue;
    if (provider === "GCash") {
      for (const m of line.matchAll(/\b(?:\d[\d \-]{11,18}\d)\b/g)) {
        const cand = cleanRefCandidate(m[0], provider);
        if (isValid(cand)) fallbackCandidates.push(cand);
      }
    } else {
      for (const m of line.matchAll(/\b[A-Z0-9][A-Z0-9\-]{6,26}[A-Z0-9]\b/g)) {
        const cand = cleanRefCandidate(m[0], provider);
        // Require at least 2 digits in unlabeled fallback to skip words/headers
        if (isValid(cand) && (cand.match(/\d/g) || []).length >= 2) {
          fallbackCandidates.push(cand);
        }
      }
    }
  }
  return fallbackCandidates[0] || "";
}

async function scanReceipt(file) {
  if (!window.Tesseract) return "";
  let worker = null;
  try {
    worker = await window.Tesseract.createWorker("eng", 1, {
      logger: (m) => {
        if (m.status === "recognizing text")
          $("upload-status").textContent = `Scanning receipt… ${Math.round((m.progress || 0) * 100)}%`;
      },
    });

    const [fullCanvas, cropCanvas] = await prepareReceiptOcrImages(file);
    const scans = [];
    for (const canvas of [cropCanvas, fullCanvas]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
      if (!blob) continue;
      const result = await worker.recognize(blob);
      scans.push(String(result?.data?.text || ""));
    }

    const text = scans.join("\n").toUpperCase();
    lastScannedReceiptText = text;
    const detectedProvider = detectReceiptProvider(text);
    if (!paymentProvider && detectedProvider) {
      const matchedSpec = PROVIDER_PATTERNS.find((p) => p.name === detectedProvider);
      if (matchedSpec && matchedSpec.method !== paymentMethod) {
        paymentMethod = matchedSpec.method;
        document
          .querySelectorAll("#payment-types .chip")
          .forEach((c) => c.classList.toggle("on", c.dataset.payment === paymentMethod));
      }
      paymentProvider = detectedProvider;
      renderPaymentProviders();
      document.querySelectorAll("#payment-providers .chip").forEach((chip) => {
        chip.classList.toggle("on", chip.dataset.provider === paymentProvider);
      });
    }

    const provider = paymentProvider || detectedProvider;
    let extracted = "";
    for (const scanText of scans) {
      extracted = extractReferenceFromText(scanText, provider);
      if (extracted) break;
    }
    if (!extracted) extracted = extractReferenceFromText(text, provider);

    if (extracted) {
      const input = $("f-reference");
      input.value = extracted;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      updateReferenceRules(true);
      receiptOcrVerified = true;
    } else {
      receiptOcrVerified = false;
    }

    setUploadStatus(
      receiptOcrVerified
        ? `${provider || "Receipt"}: reference auto-filled and verified.`
        : "Receipt scanned. Please verify the reference number.",
      receiptOcrVerified ? "ok" : "",
    );
    return text;
  } catch (_) {
    setUploadStatus("Receipt ready. Could not auto-read text — please enter reference manually.");
    return "";
  } finally {
    if (worker) {
      try { await worker.terminate(); } catch (_) {}
    }
  }
}

async function sha256File(file) {
  try {
    if (window.crypto?.subtle && file?.arrayBuffer) {
      const buffer = await file.arrayBuffer();
      const digest = await window.crypto.subtle.digest("SHA-256", buffer);
      return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    }
  } catch (_) {}
  const text = `${file?.name || "receipt"}:${file?.size || 0}:${file?.lastModified || 0}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0") + "0000000000000000000000000000000000000000";
}

async function compressReceiptToDataUrl(file) {
  try {
    if (window.createImageBitmap) {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1280;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      if (bitmap.close) bitmap.close();
      return canvas.toDataURL("image/jpeg", 0.82);
    }
  } catch (_) {}
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read receipt photo."));
    reader.readAsDataURL(file);
  });
}

async function uploadReceipt(file) {
  if (!file) throw new Error("No receipt file selected.");
  const cfgResp = await fetch("/api/cloudinary/config").catch(() => null);
  const cfg = cfgResp && cfgResp.ok ? await cfgResp.json().catch(() => ({})) : {};

  if (cfg.cloudName && cfg.uploadPreset) {
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("upload_preset", cfg.uploadPreset);
      const upResp = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/image/upload`,
        { method: "POST", body: form },
      );
      const upJson = await upResp.json().catch(() => ({}));
      if (upResp.ok && upJson.secure_url) {
        return upJson.secure_url;
      }
    } catch (_) {
      // Fallback to local receipt upload below
    }
  }

  const dataUrl = await compressReceiptToDataUrl(file);
  const resp = await fetch("/api/receipts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dataUrl }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.url) {
    throw new Error(json.error || "Could not upload receipt photo.");
  }
  return json.url;
}

