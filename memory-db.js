const menu = require("./menu");

function createMemoryDb() {
  let nextItemId = 1;
  let nextVariantId = 1;
  let nextOrderId = 1;

  const categories = menu.categories.map((cat, idx) => ({
    id: cat.id,
    name: cat.name,
    note: cat.note || null,
    sort_order: idx + 1,
  }));

  const items = [];
  const variants = [];

  for (const cat of menu.categories) {
    cat.items.forEach((item, idx) => {
      const itemId = nextItemId++;
      items.push({
        id: itemId,
        category_id: cat.id,
        name: item.n,
        description: item.d || null,
        tag: item.t || null,
        sort_order: idx + 1,
        is_available: true,
      });
      for (const variant of item.p) {
        variants.push({
          id: nextVariantId++,
          item_id: itemId,
          name: variant[0],
          price: Number(variant[1]),
          is_available: true,
        });
      }
    });
  }

  const addons = menu.addons.map((addon) => ({
    name: addon.name,
    price: Number(addon.price),
    is_available: true,
  }));

  const orders = [];
  const orderItems = [];
  const dailyCounters = new Map();
  const receipts = new Map();

  function loadMenu(includeUnavailable = false) {
    const visibleItems = includeUnavailable
      ? items
      : items.filter((i) => i.is_available);
    const visibleVariants = includeUnavailable
      ? variants
      : variants.filter((v) => v.is_available);
    const visibleAddons = includeUnavailable
      ? addons
      : addons.filter((a) => a.is_available);

    const variantByItem = new Map();
    for (const v of visibleVariants) {
      if (!variantByItem.has(v.item_id)) variantByItem.set(v.item_id, []);
      variantByItem.get(v.item_id).push({
        id: v.id,
        name: v.name,
        price: v.price,
        is_available: !!v.is_available,
      });
    }

    return {
      addons: visibleAddons
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => ({
          name: a.name,
          price: Number(a.price),
          is_available: !!a.is_available,
        })),
      tags: menu.tags,
      categories: categories
        .slice()
        .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id))
        .map((c) => ({
          id: c.id,
          name: c.name,
          note: c.note || null,
          sort_order: Number(c.sort_order || 1),
          items: visibleItems
            .filter((i) => i.category_id === c.id)
            .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
            .map((i) => {
              const itemVariants = variantByItem.get(i.id) || [];
              return {
                id: i.id,
                n: i.name,
                d: i.description || undefined,
                t: i.tag || undefined,
                is_available: !!i.is_available,
                p: itemVariants.map((v) => [v.name, v.price, v.id, v.is_available]),
                variants: itemVariants,
              };
            }),
        })),
    };
  }

  function hasDuplicateReceipt(referenceNumber, receiptHash) {
    return orders.some(
      (o) =>
        o.status !== "cancelled" &&
        ((referenceNumber && o.reference_number === referenceNumber) ||
          (receiptHash && o.receipt_hash === receiptHash)),
    );
  }

  function createOrder(payload, lines, total, day, now) {
    if (payload.paymentMethod !== "Cash") {
      if (hasDuplicateReceipt(payload.referenceNumber, payload.receiptHash)) {
        const err = new Error("Duplicate receipt");
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
    }

    const n = (dailyCounters.get(day) || 0) + 1;
    dailyCounters.set(day, n);
    const orderNo = String(n).padStart(3, "0");
    const id = nextOrderId++;

    const order = {
      id,
      order_no: orderNo,
      order_date: day,
      customer: payload.customer,
      phone: payload.phone || null,
      type: payload.type,
      table_no: payload.table || null,
      notes: payload.notes || null,
      payment_method: payload.paymentMethod,
      payment_provider: payload.paymentMethod === "Cash" ? null : payload.paymentProvider,
      receipt_url: payload.paymentMethod === "Cash" ? null : payload.receiptUrl,
      reference_number: payload.paymentMethod === "Cash" ? null : payload.referenceNumber,
      receipt_hash: payload.paymentMethod === "Cash" ? null : payload.receiptHash,
      ocr_verified: payload.paymentMethod !== "Cash" && payload.ocrVerified === true,
      cancel_reason: null,
      status: "new",
      total,
      created_at: now,
      updated_at: now,
    };
    orders.push(order);

    const itemsCopy = [];
    for (const [name, variant, lineAddons, qty, unit_price] of lines) {
      const row = {
        order_id: id,
        name,
        variant,
        addons: lineAddons,
        qty,
        unit_price,
      };
      orderItems.push(row);
      itemsCopy.push({ ...row });
    }

    return {
      id,
      order_no: orderNo,
      total,
      order: {
        ...order,
        created_at: order.created_at.toISOString(),
        updated_at: order.updated_at.toISOString(),
        items: itemsCopy,
      },
    };
  }

  function getOrderById(id) {
    const o = orders.find((x) => x.id === id);
    if (!o) return null;
    return {
      id: o.id,
      order_no: o.order_no,
      status: o.status,
      cancel_reason: o.cancel_reason || null,
      type: o.type,
      table_no: o.table_no || null,
      notes: o.notes || null,
      payment_method: o.payment_method,
      payment_provider: o.payment_provider || null,
      reference_number: o.reference_number || null,
      ocr_verified: !!o.ocr_verified,
      total: o.total,
      customer: o.customer,
      created_at: o.created_at.toISOString(),
      updated_at: o.updated_at.toISOString(),
      items: orderItems
        .filter((item) => item.order_id === o.id)
        .map(({ name, variant, addons: itemAddons, qty, unit_price }) => ({
          name,
          variant,
          addons: itemAddons,
          qty,
          unit_price,
        })),
    };
  }

  function getAdminOrders(day) {
    return orders
      .filter((o) => o.order_date === day || ["new", "preparing", "ready"].includes(o.status))
      .slice()
      .sort((a, b) => b.id - a.id)
      .map((o) => ({
        ...o,
        created_at: o.created_at.toISOString(),
        items: orderItems
          .filter((item) => item.order_id === o.id)
          .map(({ order_id, name, variant, addons: itemAddons, qty, unit_price }) => ({
            order_id,
            name,
            variant,
            addons: itemAddons,
            qty,
            unit_price,
          })),
      }));
  }

  function updateOrderStatus(id, status, cancelReason = null) {
    const o = orders.find((x) => x.id === id);
    if (!o) return false;
    o.status = status;
    if (status === "cancelled") o.cancel_reason = cancelReason;
    o.updated_at = new Date();
    return true;
  }

  function getSalesReport(from, to, date) {
    const doneOrders = orders
      .filter((o) => o.order_date >= from && o.order_date <= to && o.status === "done")
      .slice()
      .sort((a, b) => a.created_at - b.created_at || a.id - b.id);

    let sales = 0;
    let cashSales = 0;
    let ewalletSales = 0;
    let bankSales = 0;
    let cashOrders = 0;
    let ewalletOrders = 0;
    let bankOrders = 0;

    for (const o of doneOrders) {
      sales += o.total;
      if (o.payment_method === "Cash") {
        cashSales += o.total;
        cashOrders++;
      } else if (o.payment_method === "E-Wallet") {
        ewalletSales += o.total;
        ewalletOrders++;
      } else if (o.payment_method === "Bank Transfer") {
        bankSales += o.total;
        bankOrders++;
      }
    }

    const salesOrders = doneOrders.map((o) => ({
      ...o,
      items: orderItems.filter((item) => item.order_id === o.id),
    }));

    const qtyByItem = new Map();
    for (const o of salesOrders) {
      for (const item of o.items) {
        qtyByItem.set(item.name, (qtyByItem.get(item.name) || 0) + item.qty);
      }
    }
    const topSellers = [...qtyByItem.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, quantity]) => ({ name, quantity }));

    return {
      date,
      orderCount: doneOrders.length,
      sales,
      cashSales,
      ewalletSales,
      bankSales,
      cashOrders,
      ewalletOrders,
      bankOrders,
      topSellers,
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
          createdAt: o.created_at instanceof Date ? o.created_at.toISOString() : o.created_at,
        })),
    };
  }

  function getAuditRows(from, to, filter) {
    return orders
      .filter((o) => {
        if (o.order_date < from || o.order_date > to) return false;
        if (filter === "finished") return o.status === "done";
        if (filter === "cancelled") return o.status === "cancelled";
        if (filter === "review") return o.payment_method !== "Cash" && !o.ocr_verified;
        return true;
      })
      .slice()
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
  }

  function upsertCategory(id, name, note) {
    const existing = categories.find((c) => c.id === id);
    if (existing) {
      existing.name = name;
      return { id, name };
    }
    const maxSort = categories.reduce((m, c) => Math.max(m, c.sort_order), 0);
    categories.push({ id, name, note: note || null, sort_order: maxSort + 1 });
    return { id, name };
  }

  function createItem(data) {
    const maxSort = items
      .filter((i) => i.category_id === data.category_id)
      .reduce((m, i) => Math.max(m, i.sort_order), 0);
    const id = nextItemId++;
    items.push({
      id,
      category_id: data.category_id,
      name: data.name,
      description: data.description || null,
      tag: data.tag || null,
      sort_order: maxSort + 1,
      is_available: data.is_available !== false,
    });
    for (const v of data.variants || []) {
      variants.push({
        id: nextVariantId++,
        item_id: id,
        name: v.name,
        price: Math.max(0, Number(v.price) || 0),
        is_available: true,
      });
    }
    return id;
  }

  function updateItem(id, data) {
    const item = items.find((i) => i.id === id);
    if (!item) return;
    item.name = data.name;
    item.description = data.description || null;
    item.tag = data.tag || null;
    item.category_id = data.category_id;
    item.is_available = !!data.is_available;

    if (Array.isArray(data.variants)) {
      for (const v of data.variants) {
        if (!v.name) continue;
        if (v.id) {
          const existing = variants.find((x) => x.id === Number(v.id) && x.item_id === id);
          if (existing) {
            existing.name = v.name;
            existing.price = Math.max(0, Number(v.price) || 0);
            existing.is_available = !!v.is_available;
          }
        } else {
          variants.push({
            id: nextVariantId++,
            item_id: id,
            name: v.name,
            price: Math.max(0, Number(v.price) || 0),
            is_available: v.is_available !== false,
          });
        }
      }
    }
  }

  function setItemAvailability(id, available) {
    const item = items.find((i) => i.id === id);
    if (item) item.is_available = !!available;
  }

  function deleteItem(id) {
    const idx = items.findIndex((i) => i.id === id);
    if (idx !== -1) items.splice(idx, 1);
    for (let i = variants.length - 1; i >= 0; i--) {
      if (variants[i].item_id === id) variants.splice(i, 1);
    }
  }

  function updateAddon(name, price, is_available) {
    const addon = addons.find((a) => a.name === name);
    if (addon) {
      addon.price = Math.max(0, Number(price) || 0);
      addon.is_available = !!is_available;
    }
  }

  function upsertAddon(name, price) {
    const existing = addons.find((a) => a.name === name);
    if (existing) {
      existing.price = Math.max(0, Number(price) || 0);
      existing.is_available = true;
    } else {
      addons.push({ name, price: Math.max(0, Number(price) || 0), is_available: true });
    }
  }

  function deleteAddon(name) {
    const idx = addons.findIndex((a) => a.name === name);
    if (idx !== -1) addons.splice(idx, 1);
  }

  const MAX_RECEIPTS = 200;
  function saveReceiptImage(id, mimeType, buffer) {
    if (receipts.size >= MAX_RECEIPTS) {
      const oldestKey = receipts.keys().next().value;
      if (oldestKey !== undefined) receipts.delete(oldestKey);
    }
    receipts.set(id, { mimeType, buffer });
  }

  function getReceiptImage(id) {
    return receipts.get(id) || null;
  }

  return {
    loadMenu,
    hasDuplicateReceipt,
    createOrder,
    getOrderById,
    getAdminOrders,
    updateOrderStatus,
    getSalesReport,
    getAuditRows,
    upsertCategory,
    createItem,
    updateItem,
    setItemAvailability,
    deleteItem,
    updateAddon,
    upsertAddon,
    deleteAddon,
    saveReceiptImage,
    getReceiptImage,
  };
}

module.exports = { createMemoryDb };
