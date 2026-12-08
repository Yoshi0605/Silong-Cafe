require("dotenv").config();
const express = require("express");
const mysql = require("mysql2/promise");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const menu = require("./menu");
const { createMemoryDb } = require("./memory-db");

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || "").trim();
const DB_NAME = process.env.DB_NAME || "silong_cafe";
const DB_HOST = process.env.DB_HOST || "localhost";
const sslEnabled =
  String(process.env.DB_SSL || "false").toLowerCase() === "true" ||
  (DB_HOST !== "localhost" && DB_HOST !== "127.0.0.1");
const sslRejectUnauthorized =
  String(process.env.DB_SSL_REJECT_UNAUTHORIZED || "true").toLowerCase() !==
  "false";
const conn = {
  host: DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  ...(sslEnabled
    ? {
        ssl: {
          rejectUnauthorized: sslRejectUnauthorized,
          ...(process.env.DB_SSL_CA
            ? { ca: process.env.DB_SSL_CA.replace(/\\n/g, "\n") }
            : {}),
        },
      }
    : {}),
};
let pool;
let initPromise;
let useMemoryDb = false;
const memDb = createMemoryDb();

function shouldSkipSchemaInit() {
  return String(process.env.DB_SKIP_INIT || "false").toLowerCase() === "true" ||
    process.env.NODE_ENV === "production" ||
    !!process.env.VERCEL;
}

async function initDb() {
  if (!String(process.env.DB_HOST || "").trim()) {
    console.warn("[AI Studio] DB_HOST not configured — using in-memory store seeded from menu.js");
    useMemoryDb = true;
    await refreshLiveMenu();
    return;
  }

  try {
    const skipInit = shouldSkipSchemaInit();

    if (skipInit) {
      pool = createServerlessPool();
      await refreshLiveMenu();
      return;
    }

    if (process.env.DB_CREATE_DATABASE === "true") {
      const boot = await mysql.createConnection(conn);
      await boot.query(
        `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4`,
      );
      await boot.end();
    }

    pool = createServerlessPool();
    const ddl = fs
      .readFileSync(path.join(__dirname, "schema.sql"), "utf8")
      .replace(/^--.*$/gm, "");
    const [[existingOrders]] = await pool.query(
      "SELECT 1 AS present FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME='orders' LIMIT 1",
      [DB_NAME],
    );
    if (!existingOrders) {
      for (const stmt of ddl
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await pool.query(stmt);
    }

    await ensureAuditSchema();

    const [menuItemColumns] = await pool.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'menu_items'",
      [DB_NAME],
    );
    const menuItemNames = new Set(menuItemColumns.map((c) => c.COLUMN_NAME));
    if (!menuItemNames.has("is_available"))
      await pool.query("ALTER TABLE menu_items ADD COLUMN is_available TINYINT(1) NOT NULL DEFAULT 1");

    const [variantColumns] = await pool.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'menu_variants'",
      [DB_NAME],
    );
    if (!variantColumns.some((c) => c.COLUMN_NAME === "is_available"))
      await pool.query("ALTER TABLE menu_variants ADD COLUMN is_available TINYINT(1) NOT NULL DEFAULT 1");

    const [addonColumns] = await pool.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'menu_addons'",
      [DB_NAME],
    );
    if (!addonColumns.some((c) => c.COLUMN_NAME === "is_available"))
      await pool.query("ALTER TABLE menu_addons ADD COLUMN is_available TINYINT(1) NOT NULL DEFAULT 1");

    await ensureMenuSchema();
    await syncMenuSeed();
    await ensureAuditSchema();
    await refreshLiveMenu();
  } catch (e) {
    console.warn(`[AI Studio] MySQL not connected (${e.code || e.message}) — using in-memory store seeded from menu.js`);
    useMemoryDb = true;
    await refreshLiveMenu();
  }
}

function ensureDb() {
  if (!initPromise) {
    initPromise = initDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

const items = new Map(
  menu.categories.flatMap((c) => c.items).map((i) => [i.n, i]),
);
const addons = new Map(menu.addons.map((a) => [a.name, a.price]));
const STATUSES = ["new", "preparing", "ready", "done", "cancelled"];
const TYPES = ["Dine-in", "Takeout", "Pickup"];
const today = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
const clean = (s, n) =>
  String(s || "")
    .trim()
    .slice(0, n);
const wrap = (fn) => async (req, res) => {
  try {
    await ensureDb();
    await fn(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: "Server error. Please try again." });
  }
};

const app = express();
app.set("trust proxy", 1);
const json50kb = express.json({ limit: "50kb" });
app.use((req, res, next) => {
  if (req.path === "/api/receipts") return next();
  return json50kb(req, res, next);
});
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
  next();
});

function signAdminToken() {
  const payload = `admin:${Date.now()}`;
  const signature = crypto
    .createHmac("sha256", ADMIN_PASSWORD)
    .update(payload)
    .digest("base64url");
  return `${Buffer.from(payload).toString("base64url")}.${signature}`;
}

function verifyAdminToken(token) {
  if (!ADMIN_PASSWORD) return false;
  try {
    const [payloadB64, signature] = token.split(".");
    const payload = Buffer.from(payloadB64, "base64url").toString("utf8");
    const expected = crypto
      .createHmac("sha256", ADMIN_PASSWORD)
      .update(payload)
      .digest("base64url");
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
      return false;
    const created = Number(payload.split(":")[1]);
    return (
      payload.startsWith("admin:") && Date.now() - created < 8 * 60 * 60 * 1000
    );
  } catch (_) {
    return false;
  }
}

function auth(req, res, next) {
  const cookie = (req.headers.cookie || "").match(
    /(?:^|;\s*)silong_admin=([^;]+)/,
  );
  if (cookie && verifyAdminToken(decodeURIComponent(cookie[1]))) return next();
  if (req.accepts(["html", "json"]) === "html") {
    if (req.path === "/kitchen") return res.redirect("/?admin=1");
    return res.status(401).send("Login required");
  }
  return res.status(401).json({ error: "Login required" });
}

app.post("/api/admin/login", (req, res) => {
  try {
    if (!ADMIN_PASSWORD) {
      return res.status(503).json({
        error: "Admin password is not configured. Set ADMIN_PASSWORD in environment.",
      });
    }
    const password = String(req.body?.password || "").trim();

    if (password !== ADMIN_PASSWORD)
      return res.status(401).json({ error: "Invalid password" });

    const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim();
    const secure = !!process.env.VERCEL || forwardedProto === "https" || req.secure;
    const sameSite = secure ? "SameSite=None; Secure" : "SameSite=Lax";
    res.setHeader(
      "Set-Cookie",
      `silong_admin=${signAdminToken()}; HttpOnly; ${sameSite}; Path=/; Max-Age=28800`,
    );
    res.json({ ok: true });
  } catch (_) {
    res.status(500).json({ error: "Server error" });
  }
});

app.post("/api/admin/logout", (req, res) => {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const secure = !!process.env.VERCEL || forwardedProto === "https" || req.secure;
  const sameSite = secure ? "SameSite=None; Secure" : "SameSite=Lax";
  res.setHeader(
    "Set-Cookie",
    `silong_admin=; HttpOnly; ${sameSite}; Path=/; Max-Age=0`,
  );
  res.json({ ok: true });
});

app.get("/api/cloudinary/config", (_, res) => {
  res.json({
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || "",
    uploadPreset: process.env.CLOUDINARY_UPLOAD_PRESET || "",
  });
});

app.post("/api/receipts", express.json({ limit: "3mb" }), (req, res) => {
  const dataUrl = String(req.body?.dataUrl || "");
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return res.status(400).json({ error: "Invalid receipt image." });
  const id = crypto.randomBytes(12).toString("hex");
  memDb.saveReceiptImage(id, match[1], Buffer.from(match[2], "base64"));
  res.status(201).json({ url: `/api/receipts/${id}` });
});

app.get("/api/receipts/:id", (req, res) => {
  const rec = memDb.getReceiptImage(req.params.id);
  if (!rec) return res.status(404).send("Not found");
  res.type(rec.mimeType).send(rec.buffer);
});

/* ---- real-time SSE event bus ---- */
const adminEventClients = new Set();
const publicEventClients = new Set();

function writeSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (_) {}
}

function broadcastAdmin(event, data) {
  for (const client of adminEventClients) {
    writeSse(client.res, event, data);
  }
}

function broadcastOrderUpdate(order) {
  if (!order) return;
  broadcastAdmin("order:updated", order);
  for (const client of publicEventClients) {
    if (client.orderId && client.orderId === Number(order.id)) {
      writeSse(client.res, "order:updated", order);
    }
  }
}

function broadcastMenuUpdate() {
  const payload = { updatedAt: Date.now() };
  broadcastAdmin("menu:updated", payload);
  for (const client of publicEventClients) {
    writeSse(client.res, "menu:updated", payload);
  }
}

function setupSse(req, res, clientsSet, extra = {}) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 2000\n\n");
  writeSse(res, "connected", {
    ok: true,
    serverTime: Date.now(),
    serverless: !!process.env.VERCEL,
  });

  const client = { res, ...extra };
  clientsSet.add(client);

  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch (_) {
      clearInterval(heartbeat);
      clientsSet.delete(client);
    }
  }, 20000);

  let serverlessTimer = null;
  if (process.env.VERCEL) {
    serverlessTimer = setTimeout(() => {
      try { res.end(); } catch (_) {}
    }, 45000);
  }

  req.on("close", () => {
    clearInterval(heartbeat);
    if (serverlessTimer) clearTimeout(serverlessTimer);
    clientsSet.delete(client);
  });
}

app.get("/api/events", (req, res) => {
  const orderId = Number(req.query.orderId) || 0;
  setupSse(req, res, publicEventClients, { orderId });
});

app.get("/api/admin/events", auth, (req, res) => {
  setupSse(req, res, adminEventClients);
});

const orderLimits = new Map();
function orderRateLimit(req, res, next) {
  const ip = (
    req.headers["x-forwarded-for"] ||
    req.socket.remoteAddress ||
    "unknown"
  )
    .split(",")[0]
    .trim();
  const now = Date.now();
  const windowStart = now - 10 * 60 * 1000;
  if (orderLimits.size > 250) {
    for (const [k, times] of orderLimits) {
      const kept = times.filter((t) => t > windowStart);
      if (kept.length) orderLimits.set(k, kept);
      else orderLimits.delete(k);
    }
  }
  const recent = (orderLimits.get(ip) || []).filter(
    (time) => time > windowStart,
  );
  // Allow up to 15 orders per 10 minutes per IP so customers sharing café Wi-Fi are never blocked
  if (recent.length >= 15)
    return res
      .status(429)
      .json({
        error: "Too many orders from this network. Please wait a few minutes and try again.",
      });
  recent.push(now);
  orderLimits.set(ip, recent);
  next();
}

/* ---- public (customer) ---- */
app.get("/api/menu", wrap(async (_, res) => {
  if (!liveMenu) await refreshLiveMenu();
  res.json(liveMenu);
}));

app.post(
  "/api/orders",
  orderRateLimit,
  wrap(async (req, res) => {
    const b = req.body || {},
      customer = clean(b.customer, 60);
    if (!customer)
      return res.status(400).json({ error: "Please enter your name." });
    if (!TYPES.includes(b.type))
      return res
        .status(400)
        .json({ error: "Choose dine-in, takeout, or pickup." });
    const PAYMENT_TYPES = ["Cash", "E-Wallet", "Bank Transfer"];
    const PROVIDER_RULES = {
      GCash: /^\d{13}$/,
      Maya: /^[A-Za-z0-9]{12,24}$/,
      MariBank: /^[A-Za-z0-9]{10,24}$/,
      GrabPay: /^[A-Za-z0-9]{10,24}$/,
      BDO: /^[A-Za-z0-9]{8,24}$/,
      BPI: /^[A-Za-z0-9]{10,22}$/,
      UnionBank: /^[A-Za-z0-9]{10,22}$/,
      Metrobank: /^[A-Za-z0-9]{10,22}$/,
      GoTyme: /^[A-Za-z0-9]{10,22}$/,
    };
    if (!PAYMENT_TYPES.includes(b.paymentMethod))
      return res.status(400).json({ error: "Choose a payment method." });
    const paymentProvider = clean(b.paymentProvider, 30);
    const referenceNumber = clean(b.referenceNumber, 100)
      .replace(/[\s\-]/g, "")
      .toUpperCase();
    const receiptUrl = clean(b.receiptUrl, 1024);
    let receiptHash = "";
    if (b.paymentMethod !== "Cash") {
      const allowedProviders =
        b.paymentMethod === "E-Wallet"
          ? ["GCash", "Maya", "MariBank", "GrabPay"]
          : ["BDO", "BPI", "UnionBank", "Metrobank", "GoTyme"];
      if (!allowedProviders.includes(paymentProvider))
        return res
          .status(400)
          .json({ error: "Please select a valid payment provider." });
      if (
        !referenceNumber ||
        !PROVIDER_RULES[paymentProvider].test(referenceNumber)
      )
        return res
          .status(400)
          .json({
            error: `Invalid ${paymentProvider} reference number format.`,
          });
      if (!receiptUrl)
        return res
          .status(400)
          .json({ error: "A payment receipt photo is required." });
      receiptHash = /^[a-f0-9]{64}$/i.test(clean(b.receiptHash,64))
        ? clean(b.receiptHash,64).toLowerCase()
        : "";
      if (!receiptHash)
        return res.status(400).json({ error: "A valid receipt hash is required." });
    }
    if (!Array.isArray(b.items) || b.items.length === 0)
      return res.status(400).json({ error: "Your cart is empty." });
    const dbMenu = liveMenu || await loadDbMenu(false);
    const dbItems = new Map(dbMenu.categories.flatMap((c) => c.items).map((i) => [i.n, i]));
    const dbAddons = new Map(dbMenu.addons.map((a) => [a.name, a.price]));
    const lines = [];
    let total = 0;
    for (const l of b.items) {
      // prices always come from the menu, never from the browser
      const it = dbItems.get(l.name),
        opt = it && it.p.find((o) => o[0] === l.variant),
        qty = Math.floor(Number(l.qty));
      if (!opt || !(qty >= 1 && qty <= 20))
        return res
          .status(400)
          .json({ error: "An item in your order is no longer available." });
      const rawAddons = Array.isArray(l.addons) ? l.addons : [];
      const ad = [];
      for (const a of rawAddons) {
        if (!dbAddons.has(a)) {
          return res
            .status(400)
            .json({ error: `Add-on "${clean(a, 80)}" is no longer available.` });
        }
        ad.push(a);
      }
      const unit = opt[1] + ad.reduce((s, a) => s + dbAddons.get(a), 0);
      total += unit * qty;
      lines.push([it.n, opt[0], ad.join(", "), qty, unit]);
    }
    const day = today(),
      now = new Date();

    if (useMemoryDb) {
      try {
        const created = memDb.createOrder(
          {
            customer,
            phone: clean(b.phone, 20),
            type: b.type,
            table: clean(b.table, 10),
            notes: clean(b.notes, 200),
            paymentMethod: b.paymentMethod,
            paymentProvider,
            receiptUrl,
            referenceNumber,
            receiptHash,
            ocrVerified: b.ocrVerified === true,
          },
          lines,
          total,
          day,
          now,
        );
        broadcastAdmin("order:created", created.order);
        return res.status(201).json({
          id: created.id,
          order_no: created.order_no,
          total: created.total,
          created_at: now.toISOString(),
        });
      } catch (e) {
        if (e.code === "ER_DUP_ENTRY") {
          return res
            .status(409)
            .json({ error: "This receipt or reference number has already been used." });
        }
        throw e;
      }
    }

    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      if (b.paymentMethod !== "Cash") {
        const [duplicates] = await c.query(
          "SELECT id FROM orders WHERE status <> 'cancelled' AND (reference_number=? OR receipt_hash=?) LIMIT 1",
          [referenceNumber, receiptHash],
        );
        if (duplicates.length) {
          await c.rollback();
          return res.status(409).json({ error: "This receipt or reference number has already been used." });
        }
      }
      await c.query(
        "INSERT INTO daily_counters (order_date, n) VALUES (?, 1) ON DUPLICATE KEY UPDATE n = n + 1",
        [day],
      );
      const [[{ n }]] = await c.query(
        "SELECT n FROM daily_counters WHERE order_date = ?",
        [day],
      );
      const orderNo = String(n).padStart(3, "0");
      const [r] = await c.query(
        "INSERT INTO orders (order_no, order_date, customer, phone, type, table_no, notes, payment_method, payment_provider, receipt_url, reference_number, receipt_hash, ocr_verified, total, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
          orderNo,
          day,
          customer,
          clean(b.phone, 20),
          b.type,
          clean(b.table, 10),
          clean(b.notes, 200),
          b.paymentMethod,
          b.paymentMethod === "Cash" ? null : paymentProvider,
          b.paymentMethod === "Cash" ? null : receiptUrl,
          b.paymentMethod === "Cash" ? null : referenceNumber,
          b.paymentMethod === "Cash" ? null : receiptHash,
          b.paymentMethod !== "Cash" && b.ocrVerified === true ? 1 : 0,
          total,
          now,
          now,
        ],
      );
      const itemRows = lines.map((line) => [r.insertId, ...line]);
      const itemPlaceholders = itemRows
        .map(() => "(?,?,?,?,?,?)")
        .join(",");
      await c.query(
        `INSERT INTO order_items (order_id, name, variant, addons, qty, unit_price) VALUES ${itemPlaceholders}`,
        itemRows.flat(),
      );
      await c.commit();
      broadcastAdmin("order:created", {
        id: r.insertId,
        order_no: orderNo,
        order_date: day,
        customer,
        phone: clean(b.phone, 20) || null,
        type: b.type,
        table_no: clean(b.table, 10) || null,
        notes: clean(b.notes, 200) || null,
        payment_method: b.paymentMethod,
        payment_provider: b.paymentMethod === "Cash" ? null : paymentProvider,
        receipt_url: b.paymentMethod === "Cash" ? null : receiptUrl,
        reference_number: b.paymentMethod === "Cash" ? null : referenceNumber,
        receipt_hash: b.paymentMethod === "Cash" ? null : receiptHash,
        ocr_verified: b.paymentMethod !== "Cash" && b.ocrVerified === true,
        cancel_reason: null,
        status: "new",
        total,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
        items: lines.map(([name, variant, lineAddons, qty, unit_price]) => ({
          order_id: r.insertId,
          name,
          variant,
          addons: lineAddons,
          qty,
          unit_price,
        })),
      });
      res.status(201).json({ id: r.insertId, order_no: orderNo, total, created_at: now.toISOString() });
    } catch (e) {
      try { await c.rollback(); } catch (_) {}
      if (e.code === "ER_DUP_ENTRY") {
        res
          .status(409)
          .json({ error: "This receipt or reference number has already been used." });
        return;
      }
      throw e;
    } finally {
      try { c.release(); } catch (_) {}
    }
  }),
);

app.get(
  "/api/orders/:id",
  wrap(async (req, res) => {
    const id = +req.params.id || 0;
    if (useMemoryDb) {
      const o = memDb.getOrderById(id);
      return o ? res.json(o) : res.status(404).json({ error: "Not found" });
    }
    const [[o]] = await queryWithRetry(
      "SELECT id, order_no, status, cancel_reason, type, table_no, notes, payment_method, payment_provider, reference_number, ocr_verified, total, customer, created_at, updated_at FROM orders WHERE id = ?",
      [id],
    );
    if (!o) return res.status(404).json({ error: "Not found" });
    const [orderItems] = await queryWithRetry(
      "SELECT name, variant, addons, qty, unit_price FROM order_items WHERE order_id = ? ORDER BY id",
      [id],
    );
    res.json({
      ...o,
      ocr_verified: !!o.ocr_verified,
      created_at: o.created_at ? o.created_at.toISOString() : null,
      updated_at: o.updated_at ? o.updated_at.toISOString() : null,
      items: orderItems,
    });
  }),
);

/* ---- kitchen (password protected) ---- */
app.get(
  "/api/admin/orders",
  auth,
  wrap(async (_, res) => {
    if (useMemoryDb) {
      return res.json(memDb.getAdminOrders(today()));
    }
    const [orders] = await queryWithRetry(
      "SELECT * FROM orders WHERE order_date = ? OR status IN ('new','preparing','ready') ORDER BY id DESC",
      [today()],
    );
    const byId = new Map(
      orders.map((o) => [
        o.id,
        { ...o, created_at: o.created_at.toISOString(), items: [] },
      ]),
    );
    if (orders.length) {
      const orderIds = orders.map((o) => o.id);
      const placeholders = orderIds.map(() => "?").join(",");
      const [rows] = await queryWithRetry(
        `SELECT order_id, name, variant, addons, qty, unit_price FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id`,
        orderIds,
      );
      rows.forEach((r) => byId.get(r.order_id)?.items.push(r));
    }
    res.json([...byId.values()]);
  }),
);
app.patch(
  "/api/admin/orders/:id",
  auth,
  wrap(async (req, res) => {
    const id = +req.params.id || 0;
    const status = req.body.status;
    const allowedReasons = ["Fake / Invalid Receipt", "Duplicate Order", "Customer Cancelled", "Out of Stock"];
    if (status === "cancelled") {
      const cancelReason = clean(req.body.cancelReason, 255);
      if (!allowedReasons.includes(cancelReason))
        return res.status(400).json({ error: "Choose a valid cancellation reason." });
      if (useMemoryDb) {
        const ok = memDb.updateOrderStatus(id, "cancelled", cancelReason);
        if (ok) broadcastOrderUpdate(memDb.getOrderById(id));
        return res.json({ ok });
      }
      const now = new Date();
      const [r] = await queryWithRetry(
        "UPDATE orders SET status='cancelled', cancel_reason=?, updated_at=? WHERE id=?",
        [cancelReason, now, id],
      );
      if (r.affectedRows === 1) {
        const [[o]] = await queryWithRetry(
          "SELECT id, order_no, status, cancel_reason, type, table_no, notes, payment_method, payment_provider, reference_number, ocr_verified, total, customer, created_at, updated_at FROM orders WHERE id = ?",
          [id],
        );
        if (o) {
          broadcastOrderUpdate({
            ...o,
            ocr_verified: !!o.ocr_verified,
            created_at: o.created_at?.toISOString?.() || o.created_at,
            updated_at: o.updated_at?.toISOString?.() || o.updated_at,
          });
        }
      }
      return res.json({ ok: r.affectedRows === 1 });
    }
    if (!STATUSES.includes(status))
      return res.status(400).json({ error: "Bad status" });
    if (useMemoryDb) {
      const ok = memDb.updateOrderStatus(id, status);
      if (ok) broadcastOrderUpdate(memDb.getOrderById(id));
      return res.json({ ok });
    }
    const now = new Date();
    const [r] = await queryWithRetry(
      "UPDATE orders SET status = ?, updated_at = ? WHERE id = ?",
      [status, now, id],
    );
    if (r.affectedRows === 1) {
      const [[o]] = await queryWithRetry(
        "SELECT id, order_no, status, cancel_reason, type, table_no, notes, payment_method, payment_provider, reference_number, ocr_verified, total, customer, created_at, updated_at FROM orders WHERE id = ?",
        [id],
      );
      if (o) {
        broadcastOrderUpdate({
          ...o,
          ocr_verified: !!o.ocr_verified,
          created_at: o.created_at?.toISOString?.() || o.created_at,
          updated_at: o.updated_at?.toISOString?.() || o.updated_at,
        });
      }
    }
    res.json({ ok: r.affectedRows === 1 });
  }),
);
app.get(
  "/api/admin/sales",
  auth,
  wrap(async (req, res) => {
    const requested = String(req.query.date || "");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : today();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || ""))
      ? String(req.query.from)
      : date;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || ""))
      ? String(req.query.to)
      : date;

    if (useMemoryDb) {
      return res.json(memDb.getSalesReport(from, to, date));
    }

    const [[summary]] = await pool.query(
      `SELECT
        COALESCE(SUM(status = 'done'), 0) AS order_count,
        COALESCE(SUM(CASE WHEN status = 'done' THEN total ELSE 0 END), 0) AS sales,
        COALESCE(SUM(CASE WHEN status = 'done' AND payment_method = 'Cash' THEN total ELSE 0 END), 0) AS cash_sales,
        COALESCE(SUM(CASE WHEN status = 'done' AND payment_method = 'E-Wallet' THEN total ELSE 0 END), 0) AS ewallet_sales,
        COALESCE(SUM(CASE WHEN status = 'done' AND payment_method = 'Bank Transfer' THEN total ELSE 0 END), 0) AS bank_sales,
        COALESCE(SUM(status = 'done' AND payment_method = 'Cash'), 0) AS cash_orders,
        COALESCE(SUM(status = 'done' AND payment_method = 'E-Wallet'), 0) AS ewallet_orders,
        COALESCE(SUM(status = 'done' AND payment_method = 'Bank Transfer'), 0) AS bank_orders
       FROM orders WHERE order_date BETWEEN ? AND ?`,
      [from, to],
    );

    const [orderRows] = await pool.query(
      `SELECT id, order_no, customer, phone, type, table_no, notes,
              payment_method, payment_provider, receipt_url, reference_number,
              receipt_hash, ocr_verified, cancel_reason, total,
              created_at, status
       FROM orders WHERE order_date BETWEEN ? AND ? AND status = 'done'
       ORDER BY created_at ASC, id ASC`,
      [from, to],
    );

    const itemRows = orderRows.length
      ? await (async () => {
          const orderIds = orderRows.map((order) => order.id);
          const placeholders = orderIds.map(() => "?").join(",");
          const [rows] = await pool.query(
            `SELECT order_id, name, variant, addons, qty, unit_price FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id`,
            orderIds,
          );
          return rows;
        })()
      : [];
    const itemsByOrder = new Map();
    for (const row of itemRows) {
      if (!itemsByOrder.has(row.order_id)) itemsByOrder.set(row.order_id, []);
      itemsByOrder.get(row.order_id).push(row);
    }
    const salesOrders = orderRows.map((order) => ({
      ...order,
      items: itemsByOrder.get(order.id) || [],
    }));

    const [topRows] = await pool.query(
      `SELECT oi.name, SUM(oi.qty) AS quantity
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.order_date BETWEEN ? AND ? AND o.status = 'done'
       GROUP BY oi.name ORDER BY quantity DESC LIMIT 5`,
      [from, to],
    );

    res.json({
      date,
      orderCount: Number(summary.order_count),
      sales: Number(summary.sales),
      cashSales: Number(summary.cash_sales),
      ewalletSales: Number(summary.ewallet_sales),
      bankSales: Number(summary.bank_sales),
      cashOrders: Number(summary.cash_orders),
      ewalletOrders: Number(summary.ewallet_orders),
      bankOrders: Number(summary.bank_orders),
      topSellers: topRows,
      orders: salesOrders,
      receipts: salesOrders
        .filter((o) => o.receipt_url)
        .map((o) => ({
          id: o.id,
          orderNo: o.order_no,
          customer: o.customer,
          paymentMethod: o.payment_method,
          paymentProvider: o.payment_provider || "",
          referenceNumber: o.reference_number,
          ocrVerified: !!o.ocr_verified,
          total: o.total,
          receiptUrl: o.receipt_url,
          createdAt: o.created_at ? new Date(o.created_at).toISOString() : null,
        })),
    });
  }),
);
app.get("/admin", (_, res) => res.redirect("/kitchen"));
app.get("/kitchen", auth, (_, res) =>
  res.sendFile(path.join(__dirname, "views", "kitchen.html")),
);
app.get("/healthz", async (_, res) => {
  let dbStatus = useMemoryDb ? "memory" : "mysql";
  if (!useMemoryDb && pool) {
    try {
      await queryWithRetry("SELECT 1");
    } catch (_) {
      dbStatus = "reconnecting";
    }
  }
  res.json({ ok: true, mode: dbStatus, uptimeSec: Math.round(process.uptime()) });
});
app.use(express.static(path.join(__dirname, "public")));

/* ---- error handler ---- */
app.use((err, req, res, next) => {
  console.error("Unhandled request error:", err);
  if (res.headersSent) return next(err);
  const status = Number(err.status) || 500;
  res.status(status).json({
    error: status >= 400 && status < 500
      ? err.message || "Request error"
      : "Server error. Please try again.",
  });
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception (keeping process stable):", err);
});

if (require.main === module) {
  let serverInstance = null;
  ensureDb()
    .then(() => {
      serverInstance = app.listen(PORT, "0.0.0.0", () => {
        console.log(`\nSilong Café is running`);
        console.log(`  Customers: http://0.0.0.0:${PORT}/`);
        console.log(
          `  Kitchen:   http://0.0.0.0:${PORT}/kitchen  (password: ADMIN_PASSWORD)\n`,
        );
      });
    })
    .catch((e) => {
      console.error(`\nFailed to start server: ${e.message}`);
      process.exit(1);
    });

  const shutdown = (sig) => {
    console.log(`\nReceived ${sig}, closing gracefully...`);
    if (serverInstance) {
      serverInstance.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    } else {
      process.exit(0);
    }
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

module.exports = app;

let liveMenu = null;

async function syncMenuSeed() {
  if (shouldSkipSchemaInit()) return;
  for (let sort = 0; sort < menu.categories.length; sort++) {
    const category = menu.categories[sort];
    await pool.query(
      "INSERT INTO menu_categories (id,name,note,sort_order) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),note=VALUES(note),sort_order=VALUES(sort_order)",
      [category.id, category.name, category.note || null, sort + 1],
    );
  }
  for (const category of menu.categories) {
    for (let sort = 0; sort < category.items.length; sort++) {
      const item = category.items[sort];
      await pool.query(
        "INSERT INTO menu_items (category_id,name,description,tag,sort_order,is_available) VALUES (?,?,?,?,?,1) ON DUPLICATE KEY UPDATE name=VALUES(name),description=VALUES(description),tag=VALUES(tag),sort_order=VALUES(sort_order)",
        [category.id, item.n, item.d || null, item.t || null, sort + 1],
      );
      const [[row]] = await pool.query("SELECT id FROM menu_items WHERE category_id=? AND name=?", [category.id, item.n]);
      if (row) {
        for (const variant of item.p) {
          await pool.query(
            "INSERT IGNORE INTO menu_variants (item_id,name,price,is_available) VALUES (?,?,?,1)",
            [row.id, variant[0], variant[1]],
          );
        }
      }
    }
  }
  for (const addon of menu.addons) {
    await pool.query(
      "INSERT INTO menu_addons (name,price,is_available) VALUES (?,?,1) ON DUPLICATE KEY UPDATE price=VALUES(price)",
      [addon.name, addon.price],
    );
  }
}

async function loadDbMenu(includeUnavailable = false) {
  if (useMemoryDb) {
    return memDb.loadMenu(includeUnavailable);
  }
  await ensureMenuSchema();

  async function columns(table) {
    const [rows] = await pool.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
      [DB_NAME, table],
    );
    return new Set(rows.map((row) => row.COLUMN_NAME));
  }

  const categoryColumns = await columns("menu_categories");
  const itemColumns = await columns("menu_items");
  const variantColumns = await columns("menu_variants");
  const addonColumns = await columns("menu_addons");

  const categoryFields = [
    "id",
    "name",
    categoryColumns.has("note") ? "note" : "NULL AS note",
    categoryColumns.has("sort_order") ? "sort_order" : "1 AS sort_order",
  ].join(",");
  const itemFields = [
    "id","category_id","name",
    itemColumns.has("description") ? "description" : "NULL AS description",
    itemColumns.has("tag") ? "tag" : "NULL AS tag",
    itemColumns.has("sort_order") ? "sort_order" : "1 AS sort_order",
    itemColumns.has("is_available") ? "is_available" : "1 AS is_available",
  ].join(",");
  const variantFields = [
    "id","item_id","name","price",
    variantColumns.has("is_available") ? "is_available" : "1 AS is_available",
  ].join(",");
  const addonFields = [
    "name","price",
    addonColumns.has("is_available") ? "is_available" : "1 AS is_available",
  ].join(",");

  const [categories] = await pool.query(`SELECT ${categoryFields} FROM menu_categories ORDER BY ${categoryColumns.has("sort_order") ? "sort_order," : ""}id`);
  const [items] = await pool.query(`SELECT ${itemFields} FROM menu_items ${includeUnavailable ? "" : "WHERE " + (itemColumns.has("is_available") ? "is_available=1" : "1=1")} ORDER BY ${itemColumns.has("sort_order") ? "sort_order," : ""}name`);
  const [variants] = await pool.query(`SELECT ${variantFields} FROM menu_variants ${includeUnavailable ? "" : "WHERE " + (variantColumns.has("is_available") ? "is_available=1" : "1=1")} ORDER BY id`);
  const [addons] = await pool.query(`SELECT ${addonFields} FROM menu_addons ${includeUnavailable ? "" : "WHERE " + (addonColumns.has("is_available") ? "is_available=1" : "1=1")} ORDER BY name`);

  const variantByItem = new Map();
  for (const row of variants) {
    if (!variantByItem.has(row.item_id)) variantByItem.set(row.item_id, []);
    variantByItem.get(row.item_id).push({
      id: row.id,
      name: row.name,
      price: Number(row.price),
      is_available: row.is_available === undefined ? true : !!row.is_available,
    });
  }

  return {
    addons: addons.map((a) => ({ name:a.name, price:Number(a.price), is_available:a.is_available === undefined ? true : !!a.is_available })),
    tags: menu.tags,
    categories: categories.map((c) => ({
      id:c.id,
      name:c.name,
      note:c.note || null,
      sort_order:Number(c.sort_order || 1),
      items: items.filter((i) => i.category_id === c.id).map((i) => ({
        id:i.id,
        n:i.name,
        d:i.description || undefined,
        t:i.tag || undefined,
        is_available:i.is_available === undefined ? true : !!i.is_available,
        p:(variantByItem.get(i.id)||[]).map((v)=>[v.name,v.price,v.id,v.is_available]),
        variants:variantByItem.get(i.id)||[],
      })),
    })),
  };
}

async function refreshLiveMenu(notify = false) {
  liveMenu = await loadDbMenu(false);
  if (notify) broadcastMenuUpdate();
}

async function ensureMenuSchema() {
  if (shouldSkipSchemaInit()) return;
  const [tableRows] = await pool.query(
    "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN ('menu_categories','menu_items','menu_variants','menu_addons')",
    [DB_NAME],
  );
  const tables = new Set(tableRows.map((row) => row.TABLE_NAME));

  if (!tables.has("menu_categories")) {
    await pool.query(`CREATE TABLE menu_categories (
      id VARCHAR(40) PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      note VARCHAR(200) NULL,
      sort_order INT NOT NULL DEFAULT 1
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  if (!tables.has("menu_items")) {
    await pool.query(`CREATE TABLE menu_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      category_id VARCHAR(40) NOT NULL,
      name VARCHAR(100) NOT NULL,
      description VARCHAR(300) NULL,
      tag VARCHAR(20) NULL,
      sort_order INT NOT NULL DEFAULT 1,
      is_available TINYINT(1) NOT NULL DEFAULT 1,
      UNIQUE KEY uq_menu_category_name (category_id,name),
      CONSTRAINT fk_menu_category FOREIGN KEY (category_id) REFERENCES menu_categories(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  if (!tables.has("menu_variants")) {
    await pool.query(`CREATE TABLE menu_variants (
      id INT AUTO_INCREMENT PRIMARY KEY,
      item_id INT NOT NULL,
      name VARCHAR(30) NOT NULL,
      price INT NOT NULL,
      is_available TINYINT(1) NOT NULL DEFAULT 1,
      UNIQUE KEY uq_variant (item_id,name),
      CONSTRAINT fk_variant_item FOREIGN KEY (item_id) REFERENCES menu_items(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  if (!tables.has("menu_addons")) {
    await pool.query(`CREATE TABLE menu_addons (
      name VARCHAR(80) PRIMARY KEY,
      price INT NOT NULL,
      is_available TINYINT(1) NOT NULL DEFAULT 1
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }

  const specs = {
    menu_categories: [
      ["note", "VARCHAR(200) NULL"],
      ["sort_order", "INT NOT NULL DEFAULT 1"],
    ],
    menu_items: [
      ["description", "VARCHAR(300) NULL"],
      ["tag", "VARCHAR(20) NULL"],
      ["sort_order", "INT NOT NULL DEFAULT 1"],
      ["is_available", "TINYINT(1) NOT NULL DEFAULT 1"],
    ],
    menu_variants: [["is_available", "TINYINT(1) NOT NULL DEFAULT 1"]],
    menu_addons: [["is_available", "TINYINT(1) NOT NULL DEFAULT 1"]],
  };

  for (const [table, columns] of Object.entries(specs)) {
    const [rows] = await pool.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
      [DB_NAME, table],
    );
    const existing = new Set(rows.map((row) => row.COLUMN_NAME));
    for (const [name, definition] of columns) {
      if (!existing.has(name))
        await pool.query(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
}

app.get("/api/admin/menu", auth, wrap(async (_, res) => {
  res.json(await loadDbMenu(true));
}));

app.post("/api/admin/menu/categories", auth, wrap(async (req, res) => {
  const id = clean(req.body?.id, 40).toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/^-+|-+$/g, "");
  const name = clean(req.body?.name, 80);
  if (!id || !name) return res.status(400).json({ error: "Category name is required." });
  if (useMemoryDb) {
    const created = memDb.upsertCategory(id, name, clean(req.body?.note, 200) || null);
    await refreshLiveMenu(true);
    return res.status(201).json(created);
  }
  const [[next]] = await pool.query("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM menu_categories");
  await pool.query(
    "INSERT INTO menu_categories (id,name,note,sort_order) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name)",
    [id, name, clean(req.body?.note, 200) || null, next.n],
  );
  await refreshLiveMenu(true);
  res.status(201).json({ id, name });
}));

const VALID_ITEM_TAGS = new Set(["best", "sig", "new"]);
function sanitizeTag(raw) {
  const t = clean(raw, 20).toLowerCase();
  return VALID_ITEM_TAGS.has(t) ? t : null;
}

app.patch("/api/admin/menu/items/:id", auth, wrap(async (req, res) => {
  const id = +req.params.id;
  const b = req.body || {};
  const tag = sanitizeTag(b.tag);
  if (useMemoryDb) {
    memDb.updateItem(id, {
      name: clean(b.name, 100),
      description: clean(b.description, 300) || null,
      tag,
      category_id: clean(b.category_id, 40),
      is_available: !!b.is_available,
      variants: Array.isArray(b.variants)
        ? b.variants.map((v) => ({
            id: v.id,
            name: clean(v.name, 30),
            price: Math.max(0, +v.price || 0),
            is_available: !!v.is_available,
          }))
        : [],
    });
    await refreshLiveMenu(true);
    return res.json({ ok: true });
  }
  await pool.query(
    "UPDATE menu_items SET name=?,description=?,tag=?,category_id=?,is_available=? WHERE id=?",
    [clean(b.name,100), clean(b.description,300)||null, tag, clean(b.category_id,40), b.is_available?1:0, id],
  );
  if (Array.isArray(b.variants)) {
    for (const variant of b.variants) {
      const name = clean(variant.name,30);
      if (!name) continue;
      if (variant.id) {
        await pool.query("UPDATE menu_variants SET name=?,price=?,is_available=? WHERE id=? AND item_id=?", [name, Math.max(0,+variant.price||0), variant.is_available?1:0, +variant.id, id]);
      } else {
        await pool.query("INSERT INTO menu_variants (item_id,name,price,is_available) VALUES (?,?,?,1)", [id,name,Math.max(0,+variant.price||0),variant.is_available?1:0]);
      }
    }
  }
  await refreshLiveMenu(true);
  res.json({ ok:true });
}));

app.post("/api/admin/menu/items", auth, wrap(async (req,res) => {
  const b=req.body||{};
  const name=clean(b.name,100), categoryId=clean(b.category_id,40);
  const tag = sanitizeTag(b.tag);
  if(!name||!categoryId) return res.status(400).json({error:"Category and item name are required."});
  const variants=Array.isArray(b.variants)&&b.variants.length?b.variants:[{name:"Iced",price:b.price||99}];
  if (useMemoryDb) {
    const id = memDb.createItem({
      category_id: categoryId,
      name,
      description: clean(b.description, 300) || null,
      tag,
      is_available: b.is_available !== false,
      variants: variants
        .map((v) => ({ name: clean(v.name, 30), price: Math.max(0, +v.price || 0) }))
        .filter((v) => v.name),
    });
    await refreshLiveMenu(true);
    return res.status(201).json({ id });
  }
  const [[next]]=await pool.query("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM menu_items WHERE category_id=?",[categoryId]);
  const [result]=await pool.query(
    "INSERT INTO menu_items (category_id,name,description,tag,sort_order,is_available) VALUES (?,?,?,?,?,?)",
    [categoryId,name,clean(b.description,300)||null,tag,next.n,b.is_available===false?0:1],
  );
  for(const variant of variants){
    const variantName=clean(variant.name,30);
    if(variantName) await pool.query("INSERT INTO menu_variants (item_id,name,price,is_available) VALUES (?,?,?,1)",[result.insertId,variantName,Math.max(0,+variant.price||0)]);
  }
  await refreshLiveMenu(true);
  res.status(201).json({id:result.insertId});
}));

app.patch("/api/admin/menu/items/:id/availability", auth, wrap(async(req,res)=>{
  if (useMemoryDb) {
    memDb.setItemAvailability(+req.params.id, !!req.body?.available);
    await refreshLiveMenu(true);
    return res.json({ ok: true });
  }
  await pool.query("UPDATE menu_items SET is_available=? WHERE id=?",[req.body?.available?1:0,+req.params.id]);
  await refreshLiveMenu(true);
  res.json({ok:true});
}));

app.delete("/api/admin/menu/items/:id", auth, wrap(async(req,res)=>{
  if (useMemoryDb) {
    memDb.deleteItem(+req.params.id);
    await refreshLiveMenu(true);
    return res.json({ ok: true });
  }
  await pool.query("DELETE FROM menu_items WHERE id=?", [+req.params.id]);
  await refreshLiveMenu(true);
  res.json({ok:true});
}));

app.patch("/api/admin/menu/addons/:name", auth, wrap(async(req,res)=>{
  const name=decodeURIComponent(req.params.name);
  if (useMemoryDb) {
    memDb.updateAddon(name, Math.max(0, +req.body?.price || 0), !!req.body?.is_available);
    await refreshLiveMenu(true);
    return res.json({ ok: true });
  }
  await pool.query("UPDATE menu_addons SET price=?,is_available=? WHERE name=?",[Math.max(0,+req.body?.price||0),req.body?.is_available?1:0,name]);
  await refreshLiveMenu(true);
  res.json({ok:true});
}));

app.post("/api/admin/menu/addons", auth, wrap(async(req,res)=>{
  const name=clean(req.body?.name,80);
  if(!name) return res.status(400).json({error:"Add-on name is required."});
  if (useMemoryDb) {
    memDb.upsertAddon(name, Math.max(0, +req.body?.price || 0));
    await refreshLiveMenu(true);
    return res.status(201).json({ ok: true });
  }
  await pool.query("INSERT INTO menu_addons (name,price,is_available) VALUES (?,?,1) ON DUPLICATE KEY UPDATE price=VALUES(price),is_available=1",[name,Math.max(0,+req.body?.price||0)]);
  await refreshLiveMenu(true);
  res.status(201).json({ok:true});
}));

app.delete("/api/admin/menu/addons/:name", auth, wrap(async(req,res)=>{
  if (useMemoryDb) {
    memDb.deleteAddon(decodeURIComponent(req.params.name));
    await refreshLiveMenu(true);
    return res.json({ ok: true });
  }
  await pool.query("DELETE FROM menu_addons WHERE name=?",[decodeURIComponent(req.params.name)]);
  await refreshLiveMenu(true);
  res.json({ok:true});
}));

async function ensureAuditSchema() {
  if (shouldSkipSchemaInit()) return;
  const [columns] = await pool.query(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='orders'",
    [DB_NAME],
  );
  const names = new Set(columns.map((row) => row.COLUMN_NAME));
  const missing = new Map([
    ["payment_provider", "ALTER TABLE orders ADD COLUMN payment_provider VARCHAR(30) NULL AFTER payment_method"],
    ["receipt_url", "ALTER TABLE orders ADD COLUMN receipt_url VARCHAR(1024) NULL AFTER payment_provider"],
    ["reference_number", "ALTER TABLE orders ADD COLUMN reference_number VARCHAR(100) NULL AFTER receipt_url"],
    ["receipt_hash", "ALTER TABLE orders ADD COLUMN receipt_hash VARCHAR(64) NULL AFTER reference_number"],
    ["ocr_verified", "ALTER TABLE orders ADD COLUMN ocr_verified BOOLEAN NOT NULL DEFAULT FALSE AFTER receipt_hash"],
    ["cancel_reason", "ALTER TABLE orders ADD COLUMN cancel_reason VARCHAR(255) NULL AFTER ocr_verified"],
  ]);
  for (const [name, sql] of missing) {
    if (!names.has(name)) {
      console.error(`Missing TiDB column: orders.${name}`);
      console.error(`Run in TiDB Cloud: ${sql};`);
      await pool.query(sql);
    }
  }

  const [indexes] = await pool.query(
    "SHOW INDEX FROM orders WHERE Key_name='uq_reference_number'",
  );
  if (indexes.length)
    await pool.query("ALTER TABLE orders DROP INDEX uq_reference_number");

  const [receiptHashIndex] = await pool.query(
    "SHOW INDEX FROM orders WHERE Key_name='idx_receipt_hash'",
  );
  if (!receiptHashIndex.length)
    await pool.query("ALTER TABLE orders ADD KEY idx_receipt_hash (receipt_hash)");
}

app.post("/api/orders/check-receipt", wrap(async (req, res) => {
  const referenceNumber = clean(req.body?.referenceNumber, 100).replace(/\s/g, "").toUpperCase();
  const receiptHash = /^[a-f0-9]{64}$/i.test(clean(req.body?.receiptHash,64)) ? clean(req.body?.receiptHash,64).toLowerCase() : "";
  if (!referenceNumber || !receiptHash)
    return res.status(400).json({ error: "A payment reference and receipt hash are required." });
  if (useMemoryDb) {
    if (memDb.hasDuplicateReceipt(referenceNumber, receiptHash))
      return res.status(409).json({ error: "This receipt or reference number has already been used." });
    return res.json({ ok: true });
  }
  const [duplicates] = await pool.query(
    "SELECT id FROM orders WHERE status <> 'cancelled' AND (reference_number=? OR receipt_hash=?) LIMIT 1",
    [referenceNumber, receiptHash],
  );
  if (duplicates.length)
    return res.status(409).json({ error: "This receipt or reference number has already been used." });
  res.json({ ok:true });
}));
app.get("/api/admin/audit", auth, wrap(async (req, res) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || "")) ? String(req.query.from) : today();
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || "")) ? String(req.query.to) : from;
  const filter = String(req.query.filter || "all");
  if (useMemoryDb) {
    return res.json(memDb.getAuditRows(from, to, filter));
  }
  let condition = "order_date BETWEEN ? AND ?";
  const params = [from, to];
  if (filter === "finished") condition += " AND status='done'";
  if (filter === "cancelled") condition += " AND status='cancelled'";
  if (filter === "review") condition += " AND payment_method <> 'Cash' AND ocr_verified=FALSE";
  const [rows] = await pool.query(
    `SELECT id, order_no, order_date, created_at, customer, type, payment_method, payment_provider,
      receipt_url, reference_number, receipt_hash, ocr_verified, cancel_reason, status, total
     FROM orders WHERE ${condition} ORDER BY created_at DESC, id DESC`,
    params,
  );
  res.json(rows);
}));

function createServerlessPool() {
  if (!globalThis._silongPool) {
    globalThis._silongPool = mysql.createPool({
      ...conn,
      database: DB_NAME,
      timezone: "Z",
      connectionLimit: process.env.VERCEL ? 2 : 5,
      maxIdle: 2,
      idleTimeout: 10000,
      queueLimit: 0,
      connectTimeout: 20000,
      waitForConnections: true,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
    });
  }
  return globalThis._silongPool;
}

async function queryWithRetry(sql, params = []) {
  const transientCodes = new Set([
    "ECONNRESET",
    "PROTOCOL_CONNECTION_LOST",
    "ETIMEDOUT",
    "EPIPE",
    "ER_CLIENT_INTERACTION_TIMEOUT",
    "ECONNREFUSED",
  ]);
  try {
    return await pool.query(sql, params);
  } catch (error) {
    if (!transientCodes.has(error.code)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (globalThis._silongPool?.end) {
      try { await globalThis._silongPool.end(); } catch (_) {}
    }
    globalThis._silongPool = undefined;
    pool = createServerlessPool();
    return await pool.query(sql, params);
  }
}
