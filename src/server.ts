import "dotenv/config";
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import jwt from "jsonwebtoken";
import { randomUUID, randomInt } from "node:crypto";
import swaggerUi from "swagger-ui-express";
import listEndpoints from "express-list-endpoints";
import { readFileSync } from "node:fs";
// const listEndpoints = require("express-list-endpoints");

const app = express();
const PORT = Number(process.env.PORT || 4010);
const SECRET = process.env.JWT_SECRET || "local-only-payflares-secret";
const latency = Number(process.env.MOCK_LATENCY_MS || 0);
app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);
app.use(express.json());
app.use((req, _res, next) => {
  if (latency) setTimeout(next, latency);
  else next();
});

const now = () => new Date().toISOString();
const id = () => randomUUID();
const kes = (n: number) => Math.round(n * 100); // API money values are integer cents
const coins = ["USDT", "USDC", "BTC", "ETH", "SOL"] as const;
type Coin = (typeof coins)[number];
type PaymentStatus =
  "pending" | "processing" | "success" | "failed" | "refunded" | "price_moved";
const rates: Record<Coin, number> = {
  USDT: 130.05,
  USDC: 130.13,
  BTC: 6061289,
  ETH: 189809,
  SOL: 7982,
};
const spreads: Record<Coin, number> = {
  USDT: 0.025,
  USDC: 0.025,
  BTC: 0.04,
  ETH: 0.045,
  SOL: 0.055,
};
const state = {
  users: [
    {
      id: "usr_demo_001",
      phone: "+254712345678",
      email: "demo@payflares.co.ke",
      password: "Password123!",
      pin: "123456",
      name: "Demo User",
      status: "active",
      tier: 1,
      language: "en",
      daily_limit_used: 0,
      created_at: now(),
    },
  ],
  wallets: coins.map((coin, i) => ({
    id: `wal_${coin.toLowerCase()}`,
    user_id: "usr_demo_001",
    coin,
    network: coin === "USDT" || coin === "USDC" ? "TRC20" : coin,
    address: `TMock${coin}Address${"1234567890".slice(i)}`,
    balance_minor: [2500000, 1250000, 150000, 80000, 400000][i],
    created_at: now(),
  })),
  transactions: [] as any[],
  quotes: [] as any[],
  payments: [] as any[],
  events: [] as any[],
  saved: [
    {
      id: "sav_001",
      user_id: "usr_demo_001",
      label: "Nairobi Water",
      paybill: "444400",
      account: "123456",
    },
  ],
  tickets: [] as any[],
  devices: [
    {
      id: "dev_001",
      user_id: "usr_demo_001",
      device_id: "web-demo",
      device_name: "Chrome on macOS",
      trusted: true,
      last_seen_at: now(),
      ip: "127.0.0.1",
    },
  ],
  kyc: { tier: 1, status: "approved" },
  config: {
    fees: { paybill: 8600, till: 3100, mpesa: 3100, bank: 8600 },
    spreads,
    network_rate: 0.005,
    excise_rate: 0.15,
  },
};
const publicUser = (u: any) => ({
  id: u.id,
  phone: u.phone,
  email: u.email,
  name: u.name,
  status: u.status,
  tier: u.tier,
  language: u.language,
});
function tokenFor(u: any) {
  return jwt.sign(
    { sub: u.id, role: u.id === "usr_admin_001" ? "admin" : "user" },
    SECRET,
    { expiresIn: "2h" },
  );
}
function auth(req: Request, res: Response, next: NextFunction) {
  const raw = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!raw) {
    return res
      .status(401)
      .json(error("UNAUTHORIZED", "Bearer token required", false, req));
  }
  try {
    (req as any).user = jwt.verify(raw, SECRET);
    next();
  } catch {
    return res
      .status(401)
      .json(error("TOKEN_INVALID", "Token is invalid or expired", false, req));
  }
}
function error(
  code: string,
  message: string,
  retryable = false,
  req?: Request,
) {
  return {
    code,
    message,
    trace_id: req?.header("x-trace-id") || `tr_${randomUUID()}`,
    retryable,
  };
}
function fail(
  res: Response,
  req: Request,
  code: string,
  message: string,
  status = 400,
  retryable = false,
) {
  return res.status(status).json(error(code, message, retryable, req));
}
function currentUser(req: Request) {
  const uid = (req as any).user?.sub || "usr_demo_001";
  return state.users.find((u) => u.id === uid) || state.users[0];
}
function minor(value: any) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}
function quoteMath(amountKesMinor: number, coin: Coin, paymentType: string) {
  const amount = amountKesMinor / 100,
    spread = amount * spreads[coin];
  const flat =
    paymentType === "paybill" || paymentType === "bank"
      ? 86
      : paymentType === "till" || paymentType === "mpesa"
        ? 31
        : 0;
  const network = Math.max(amount * 0.005, 5);
  const excise = (spread + flat + network) * 0.15;
  const total = amount + spread + flat + network + excise;
  return {
    recipient_amount_kes_minor: amountKesMinor,
    spread_kes_minor: kes(spread),
    flat_fee_kes_minor: kes(flat),
    network_fee_kes_minor: kes(network),
    excise_kes_minor: kes(excise),
    fee_kes_minor: kes(spread + flat + network + excise),
    total_kes_minor: kes(total),
    you_pay_coin_minor: Math.round((total / rates[coin]) * 1e6),
    rate: rates[coin],
    spread_rate: spreads[coin],
  };
}
function addTransaction(
  userId: string,
  type: string,
  coin: string,
  amount: number,
  status = "success",
  extra: any = {},
) {
  const tx = {
    id: id(),
    user_id: userId,
    type,
    coin,
    amount_coin_minor: amount,
    amount_kes_minor: 0,
    fee_kes_minor: 0,
    status,
    reference: `PFL-${randomInt(100000, 999999)}`,
    receipt_code: `PF-${randomInt(10000000, 99999999)}`,
    created_at: now(),
    ...extra,
  };
  state.transactions.unshift(tx);
  return tx;
}

app.get("/health", (_req, res) =>
  res.json({
    status: "ok",
    service: "payflares-mock-api",
    mode: "mock",
    timestamp: now(),
  }),
);
app.get("/v1/health", (_req, res) =>
  res.json({
    status: "ok",
    service: "payflares-mock-api",
    mode: "mock",
    timestamp: now(),
  }),
);

// Auth: demo credentials are demo@payflares.co.ke / Password123!, PIN 123456, OTP 123456.
app.post("/v1/auth/register", (req, res) => {
  const { phone, email, password } = req.body || {};
  if (!phone || !email || !password)
    return fail(
      res,
      req,
      "VALIDATION_ERROR",
      "phone, email and password are required",
    );
  if (state.users.some((u) => u.phone === phone || u.email === email))
    return fail(res, req, "USER_EXISTS", "An account already exists");
  const u: any = {
    id: id(),
    phone,
    email,
    password,
    name: "New User",
    status: "pending_verification",
    tier: 0,
    language: "en",
    daily_limit_used: 0,
    created_at: now(),
  };
  state.users.push(u);
  res
    .status(201)
    .json({ user: publicUser(u), otp_required: true, dev_otp: "123456" });
});
app.post("/v1/auth/verify-otp", (req, res) => {
  const u =
    state.users.find((x) => x.phone === req.body?.phone) || state.users[0];
  if (req.body?.otp !== "123456")
    return fail(res, req, "OTP_INCORRECT", "The OTP is incorrect");
  u.status = "active";
  res.json({
    user: publicUser(u),
    access_token: tokenFor(u),
    refresh_token: `mock_refresh_${u.id}`,
    token_type: "Bearer",
    expires_in: 7200,
  });
});
app.post("/v1/auth/login", (req, res) => {
  const { phone, email, password } = req.body || {};
  const u = state.users.find(
    (x) => (x.phone === phone || x.email === email) && x.password === password,
  );
  if (!u)
    return fail(
      res,
      req,
      "INVALID_CREDENTIALS",
      "Phone/email or password is incorrect",
      401,
    );
  u.status = "active";
  u.last_login_at = now();
  res.json({
    user: publicUser(u),
    access_token: tokenFor(u),
    refresh_token: `mock_refresh_${u.id}`,
    token_type: "Bearer",
    expires_in: 7200,
  });
});
app.post("/v1/auth/refresh", (req, res) => {
  const refresh = String(req.body?.refresh_token || "");
  const u = state.users.find((x) => refresh === `mock_refresh_${x.id}`);
  if (!u)
    return fail(res, req, "REFRESH_INVALID", "Refresh token is invalid", 401);
  res.json({
    access_token: tokenFor(u),
    refresh_token: refresh,
    token_type: "Bearer",
    expires_in: 7200,
  });
});
app.post("/v1/auth/logout", auth, (_req, res) => res.json({ success: true }));
app.post("/v1/auth/forgot-pin", (req, res) =>
  res.json({ success: true, otp_required: true, dev_otp: "123456" }),
);
app.post("/v1/auth/reset-pin", (req, res) => {
  if (
    req.body?.otp !== "123456" ||
    !/^\d{6}$/.test(String(req.body?.pin || ""))
  )
    return fail(
      res,
      req,
      "PIN_RESET_INVALID",
      "Valid OTP and six-digit PIN required",
    );
  currentUser(req).pin = req.body.pin;
  res.json({ success: true });
});
app.get("/v1/auth/devices", auth, (req, res) =>
  res.json(state.devices.filter((d) => d.user_id === currentUser(req).id)),
);
app.delete("/v1/auth/devices/:id", auth, (req, res) => {
  state.devices = state.devices.filter((d) => d.id !== req.params.id);
  res.json({ success: true });
});

app.get("/v1/wallet", auth, (req, res) => {
  const ws = state.wallets.filter((w) => w.user_id === currentUser(req).id);
  const total = ws.reduce(
    (s, w) => s + (w.balance_minor / 1e6) * rates[w.coin as Coin],
    0,
  );
  res.json({
    currency: "KES",
    total_balance_kes_minor: kes(total),
    wallets: ws.map((w) => ({
      ...w,
      balance_coin: w.balance_minor / 1e6,
      balance_kes_minor: kes((w.balance_minor / 1e6) * rates[w.coin as Coin]),
      price_kes: rates[w.coin as Coin],
    })),
  });
});
app.get("/v1/wallet/:coin", auth, (req, res) => {
  const w = state.wallets.find(
    (x) =>
      x.user_id === currentUser(req).id &&
      x.coin === req.params.coin.toUpperCase(),
  );
  if (!w) return fail(res, req, "WALLET_NOT_FOUND", "Wallet not found", 404);
  res.json({
    ...w,
    balance_coin: w.balance_minor / 1e6,
    price_kes: rates[w.coin as Coin],
    minimum_deposit: w.coin === "BTC" ? "0.0001" : "1",
  });
});
app.post("/v1/wallet/deposit-address", auth, (req, res) => {
  const coin = String(req.body?.coin || "USDT").toUpperCase() as Coin;
  if (!coins.includes(coin))
    return fail(res, req, "UNSUPPORTED_COIN", "Unsupported coin");
  const network = String(
    req.body?.network || (coin === "USDT" || coin === "USDC" ? "TRC20" : coin),
  );
  res.json({
    coin,
    network,
    address: `TMock${coin}${randomUUID().replaceAll("-", "").slice(0, 24)}`,
    minimum_deposit: coin === "BTC" ? "0.0001" : "1",
    warning:
      "Only send the selected asset on the selected network. Deposits on other networks may be lost.",
  });
});
app.get("/v1/prices", (_req, res) =>
  res.json({
    currency: "KES",
    prices: coins.map((coin, i) => ({
      coin,
      price_kes: rates[coin],
      change_24h: [1.24, -0.32, 2.14, 1.08, 4.21][i],
      updated_at: now(),
    })),
  }),
);
app.get("/v1/activity", auth, (req, res) => {
  let rows = state.transactions.filter(
    (t) => t.user_id === currentUser(req).id,
  );
  if (req.query.type) rows = rows.filter((t) => t.type === req.query.type);
  if (req.query.status)
    rows = rows.filter((t) => t.status === req.query.status);
  const page = Math.max(1, Number(req.query.page) || 1),
    limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  res.json({
    data: rows.slice((page - 1) * limit, page * limit),
    pagination: {
      page,
      limit,
      total: rows.length,
      total_pages: Math.ceil(rows.length / limit),
    },
  });
});

app.post("/v1/quotes", auth, (req, res) => {
  const { coin, payment_type, recipient, account, amount_kes_minor } =
    req.body || {};
  const c = String(coin || "").toUpperCase() as Coin;
  if (
    !coins.includes(c) ||
    !["paybill", "till", "mpesa", "bank", "payflares_user"].includes(
      payment_type,
    ) ||
    !recipient ||
    minor(amount_kes_minor) <= 0
  )
    return fail(
      res,
      req,
      "VALIDATION_ERROR",
      "Valid coin, payment_type, recipient and positive amount_kes_minor are required",
    );
  const math = quoteMath(minor(amount_kes_minor), c, payment_type);
  const q = {
    id: id(),
    user_id: currentUser(req).id,
    coin: c,
    payment_type,
    recipient,
    account: account || null,
    amount_kes_minor: minor(amount_kes_minor),
    ...math,
    status: "active",
    expires_at: new Date(Date.now() + 90000).toISOString(),
    idempotency_key: req.header("idempotency-key") || id(),
    created_at: now(),
  };
  state.quotes.push(q);
  res.status(201).json(q);
});
app.post("/v1/payments/confirm", auth, (req, res) => {
  const key = req.header("idempotency-key") || req.body?.idempotency_key;
  if (!key)
    return fail(
      res,
      req,
      "IDEMPOTENCY_KEY_REQUIRED",
      "Idempotency-Key header is required",
    );
  const existing = state.payments.find((p) => p.idempotency_key === key);
  if (existing) return res.json(existing);
  const q = state.quotes.find(
    (x) => x.id === req.body?.quote_id && x.user_id === currentUser(req).id,
  );
  if (!q) return fail(res, req, "QUOTE_NOT_FOUND", "Quote not found", 404);
  if (q.status !== "active" || Date.parse(q.expires_at) <= Date.now()) {
    q.status = "expired";
    return fail(res, req, "QUOTE_EXPIRED", "Quote has expired");
  }
  if (req.body?.pin !== currentUser(req).pin)
    return fail(res, req, "PIN_INCORRECT", "Transaction PIN is incorrect");
  const w = state.wallets.find(
    (x) => x.user_id === q.user_id && x.coin === q.coin,
  );
  if (!w || w.balance_minor < q.you_pay_coin_minor)
    return fail(
      res,
      req,
      "INSUFFICIENT_BALANCE",
      "Insufficient wallet balance",
    );
  w.balance_minor -= q.you_pay_coin_minor;
  q.status = "used";
  const p: any = {
    id: id(),
    quote_id: q.id,
    user_id: q.user_id,
    payment_type: q.payment_type,
    recipient: q.recipient,
    account_number: q.account,
    amount_kes_minor: q.amount_kes_minor,
    status: "processing",
    instapay_reference: `MOCK-${randomInt(100000, 999999)}`,
    mpesa_code: null,
    receipt_code: `PF-${randomInt(10000000, 99999999)}`,
    failure_reason: null,
    retry_count: 0,
    idempotency_key: key,
    created_at: now(),
  };
  state.payments.unshift(p);
  addTransaction(
    q.user_id,
    "payment",
    q.coin,
    q.you_pay_coin_minor,
    "processing",
    {
      amount_kes_minor: q.amount_kes_minor,
      fee_kes_minor: q.fee_kes_minor,
      payment_id: p.id,
      reference: p.instapay_reference,
      receipt_code: p.receipt_code,
    },
  );
  res.status(202).json(p);
});
app.get("/v1/payments", auth, (req, res) => {
  const rows = state.payments.filter((p) => p.user_id === currentUser(req).id);
  res.json({ data: rows });
});
app.get("/v1/payments/:id", auth, (req, res) => {
  const p = state.payments.find(
    (x) => x.id === req.params.id && x.user_id === currentUser(req).id,
  );
  return p
    ? res.json(p)
    : fail(res, req, "PAYMENT_NOT_FOUND", "Payment not found", 404);
});
app.post("/v1/payments/:id/retry", auth, (req, res) => {
  const p = state.payments.find(
    (x) => x.id === req.params.id && x.user_id === currentUser(req).id,
  );
  if (!p) return fail(res, req, "PAYMENT_NOT_FOUND", "Payment not found", 404);
  if (p.status !== "failed")
    return fail(
      res,
      req,
      "PAYMENT_NOT_RETRYABLE",
      "Only failed, uncharged payments can be retried",
    );
  res.status(409).json({
    code: "NEW_QUOTE_REQUIRED",
    message: "Create a new quote before retrying",
  });
});

// Test controls make Instapay outcomes deterministic. POST /v1/mock/instapay/complete/:paymentId
app.post("/v1/mock/instapay/complete/:paymentId", (req, res) => {
  const p = state.payments.find((x) => x.id === req.params.paymentId);
  if (!p) return fail(res, req, "PAYMENT_NOT_FOUND", "Payment not found", 404);
  p.status = req.body?.status === "failed" ? "failed" : "success";
  p.mpesa_code =
    p.status === "success" ? `QAB${randomInt(100000, 999999)}` : null;
  p.completed_at = now();
  const tx = state.transactions.find((t) => t.payment_id === p.id);
  if (tx) tx.status = p.status;
  res.json(p);
});
app.post("/v1/webhooks/instapay", (req, res) => {
  const webhookId = String(
    req.header("x-mock-webhook-id") || req.body?.webhook_id || id(),
  );
  if (state.events.some((e) => e.webhook_id === webhookId))
    return res.json({ received: true, duplicate: true });
  const p = state.payments.find(
    (x) =>
      x.instapay_reference === req.body?.reference ||
      x.id === req.body?.payment_id,
  );
  state.events.push({
    id: id(),
    payment_id: p?.id || null,
    webhook_id: webhookId,
    raw_payload: req.body,
    signature_ok: true,
    processed_at: now(),
  });
  if (p) {
    p.status = req.body?.status === "failed" ? "failed" : "success";
    p.mpesa_code = req.body?.mpesa_code || null;
    const tx = state.transactions.find((t) => t.payment_id === p.id);
    if (tx) tx.status = p.status;
  }
  res.json({ received: true, processed: !!p });
});
app.get("/v1/instapay/status/:reference", (req, res) => {
  const p = state.payments.find(
    (x) =>
      x.instapay_reference === req.params.reference ||
      x.id === req.params.reference,
  );
  res.json({
    reference: req.params.reference,
    status: p?.status || "not_found",
    mock: true,
  });
});

app.post("/v1/swaps", auth, (req, res) => {
  const from = String(req.body?.from_coin || "").toUpperCase() as Coin,
    to = String(req.body?.to_coin || "").toUpperCase() as Coin,
    amount = minor(req.body?.amount);
  if (
    !coins.includes(from) ||
    !coins.includes(to) ||
    from === to ||
    amount <= 0
  )
    return fail(
      res,
      req,
      "VALIDATION_ERROR",
      "Valid distinct coins and positive amount required",
    );
  const a = state.wallets.find(
      (w) => w.user_id === currentUser(req).id && w.coin === from,
    ),
    b = state.wallets.find(
      (w) => w.user_id === currentUser(req).id && w.coin === to,
    );
  if (!a || !b || a.balance_minor < amount)
    return fail(res, req, "INSUFFICIENT_BALANCE", "Insufficient balance");
  const out = Math.floor(
    (((amount / 1e6) * rates[from] * 0.995) / rates[to]) * 1e6,
  );
  a.balance_minor -= amount;
  b.balance_minor += out;
  const tx = addTransaction(
    currentUser(req).id,
    "swap",
    from,
    amount,
    "success",
    { from_coin: from, to_coin: to, received_coin_minor: out, fee_rate: 0.005 },
  );
  res
    .status(201)
    .json({ ...tx, received_coin: to, received_amount_minor: out });
});
app.post("/v1/buy", auth, (req, res) => {
  const coin = String(req.body?.coin || "USDT").toUpperCase() as Coin,
    amount = minor(req.body?.amount_kes_minor);
  if (!coins.includes(coin) || amount <= 0)
    return fail(
      res,
      req,
      "VALIDATION_ERROR",
      "Valid coin and amount_kes_minor required",
    );
  const p = {
    id: id(),
    user_id: currentUser(req).id,
    type: "buy",
    coin,
    amount_kes_minor: amount,
    status: "processing",
    instapay_reference: `STK-${randomInt(100000, 999999)}`,
    created_at: now(),
  };
  state.payments.unshift(p);
  res.status(202).json({
    ...p,
    stk_push: {
      status: "sent",
      phone: req.body?.phone || currentUser(req).phone,
    },
    message: "Approve the M-Pesa prompt to continue",
  });
});
app.post("/v1/send/payflares", auth, (req, res) => {
  const coin = String(req.body?.coin || "").toUpperCase() as Coin,
    amount = minor(req.body?.amount);
  const w = state.wallets.find(
    (x) => x.user_id === currentUser(req).id && x.coin === coin,
  );
  if (!w || amount <= 0 || w.balance_minor < amount)
    return fail(res, req, "INSUFFICIENT_BALANCE", "Insufficient balance");
  w.balance_minor -= amount;
  const tx = addTransaction(
    currentUser(req).id,
    "send",
    coin,
    amount,
    "success",
    { recipient: req.body?.to_phone || req.body?.to_user, fee_kes_minor: 0 },
  );
  res.status(201).json(tx);
});
app.post("/v1/send/external", auth, (req, res) => {
  const coin = String(req.body?.coin || "").toUpperCase() as Coin,
    amount = minor(req.body?.amount),
    w = state.wallets.find(
      (x) => x.user_id === currentUser(req).id && x.coin === coin,
    );
  if (req.body?.pin !== currentUser(req).pin)
    return fail(res, req, "PIN_INCORRECT", "Transaction PIN is incorrect");
  if (!w || amount <= 0 || w.balance_minor < amount)
    return fail(res, req, "INSUFFICIENT_BALANCE", "Insufficient balance");
  w.balance_minor -= amount;
  res
    .status(202)
    .json(
      addTransaction(
        currentUser(req).id,
        "withdraw",
        coin,
        amount,
        "processing",
        { network: req.body?.network, address: req.body?.address },
      ),
    );
});

const services = [
  { name: "Nairobi Water", paybill: "444400", category: "Utilities" },
  { name: "GOtv", paybill: "423655", category: "TV" },
  { name: "StarTimes", paybill: "585858", category: "TV" },
  { name: "SHA", paybill: "200222", category: "Healthcare" },
  { name: "Zuku", paybill: "320320", category: "Internet" },
];
app.get("/v1/services/popular", (_req, res) => res.json({ data: services }));
app.get("/v1/services/search", (req, res) =>
  res.json({
    data: services.filter((s) =>
      `${s.name} ${s.paybill}`
        .toLowerCase()
        .includes(String(req.query.q || "").toLowerCase()),
    ),
  }),
);
app.get("/v1/saved-paybills", auth, (req, res) =>
  res.json(state.saved.filter((x) => x.user_id === currentUser(req).id)),
);
app.post("/v1/saved-paybills", auth, (req, res) => {
  const x = {
    id: id(),
    user_id: currentUser(req).id,
    label: req.body?.label,
    paybill: req.body?.paybill,
    account: req.body?.account,
    last_used_at: null,
  };
  state.saved.push(x);
  res.status(201).json(x);
});
app.delete("/v1/saved-paybills/:id", auth, (req, res) => {
  state.saved = state.saved.filter((x) => x.id !== req.params.id);
  res.json({ success: true });
});
app.post("/v1/receipts/verify", (req, res) => {
  const tx = state.transactions.find(
    (x) => x.receipt_code === req.body?.receipt_code,
  );
  res.json({
    valid: !!tx,
    receipt: tx
      ? {
          receipt_code: tx.receipt_code,
          type: tx.type,
          coin: tx.coin,
          amount_coin_minor: tx.amount_coin_minor,
          status: tx.status,
          created_at: tx.created_at,
        }
      : null,
  });
});
app.post("/v1/kyc/submit", auth, (req, res) => {
  state.kyc = { tier: 2, status: "pending", submitted_at: now() };
  res.status(202).json(state.kyc);
});
app.get("/v1/kyc/status", auth, (_req, res) => res.json(state.kyc));
app.get("/v1/profile", auth, (req, res) =>
  res.json({
    ...publicUser(currentUser(req)),
    limits: {
      daily_limit_kes_minor: 50000000,
      daily_limit_used_kes_minor: currentUser(req).daily_limit_used,
    },
    preferences: { language: currentUser(req).language },
  }),
);
app.put("/v1/profile", auth, (req, res) => {
  const u = currentUser(req);
  if (req.body?.name) u.name = req.body.name;
  if (req.body?.language) u.language = req.body.language;
  res.json(publicUser(u));
});
app.get("/v1/referral", auth, (_req, res) =>
  res.json({
    code: "PAYFLARES-DEMO",
    link: "https://payflares.co.ke/join/PAYFLARES-DEMO",
    earnings_kes_minor: 0,
    referrals: [],
  }),
);
app.post("/v1/support/tickets", auth, (req, res) => {
  const t = {
    id: id(),
    user_id: currentUser(req).id,
    topic: req.body?.topic || "general",
    subject: req.body?.subject || "Support request",
    status: "open",
    created_at: now(),
  };
  state.tickets.push(t);
  res.status(201).json(t);
});
app.get("/v1/support/faqs", (_req, res) =>
  res.json({
    data: [
      {
        id: "faq_1",
        question: "How long do payments take?",
        answer:
          "Most mobile-money payments complete within minutes. Delayed payments remain processing until confirmed.",
      },
      {
        id: "faq_2",
        question: "Which networks are supported?",
        answer:
          "Supported networks are shown when requesting a deposit address.",
      },
    ],
  }),
);

// Admin mock endpoints. Demo admin login: admin@payflares.co.ke / Admin123! (role token is granted below).
app.post("/v1/mock/admin-token", (_req, res) =>
  res.json({
    access_token: jwt.sign({ sub: "usr_admin_001", role: "admin" }, SECRET, {
      expiresIn: "2h",
    }),
    token_type: "Bearer",
  }),
);
function admin(req: Request, res: Response, next: NextFunction) {
  auth(req, res, () => {
    if ((req as any).user?.role !== "admin")
      return fail(res, req, "FORBIDDEN", "Admin role required", 403);
    next();
  });
}
app.get("/v1/admin/payments", admin, (req, res) =>
  res.json({
    data: state.payments.filter(
      (p) => !req.query.status || p.status === req.query.status,
    ),
  }),
);
app.post("/v1/admin/payments/:id/retry", admin, (req, res) => {
  const p = state.payments.find((x) => x.id === req.params.id);
  if (!p) return fail(res, req, "PAYMENT_NOT_FOUND", "Payment not found", 404);
  p.retry_count++;
  p.status = "processing";
  res.json(p);
});
app.get("/v1/admin/kyc", admin, (_req, res) =>
  res.json({
    data: [{ id: "kyc_demo_001", user_id: "usr_demo_001", ...state.kyc }],
  }),
);
app.post("/v1/admin/kyc/:id/:decision", admin, (req, res) => {
  if (!["approve", "reject"].includes(req.params.decision))
    return fail(
      res,
      req,
      "INVALID_DECISION",
      "Decision must be approve or reject",
    );
  state.kyc.status =
    req.params.decision === "approve" ? "approved" : "rejected";
  res.json({ id: req.params.id, ...state.kyc, reviewed_at: now() });
});
app.get("/v1/admin/config/fees", admin, (_req, res) => res.json(state.config));
app.put("/v1/admin/config/fees", admin, (req, res) => {
  state.config = { ...state.config, ...req.body };
  res.json(state.config);
});

// Convenience: reset all mutable demo data without restarting the process.
app.post("/v1/mock/reset", (_req, res) => {
  state.transactions.length = 0;
  state.quotes.length = 0;
  state.payments.length = 0;
  state.events.length = 0;
  state.wallets.forEach(
    (w, i) => (w.balance_minor = [2500000, 1250000, 150000, 80000, 400000][i]),
  );
  state.kyc = { tier: 1, status: "approved" };
  res.json({ success: true, message: "Mock state reset" });
});

type DiscoveredEndpoint = {
  path: string;
  methods: string[];
  middlewares?: string[];
};

// const listEndpoints = require("express-list-endpoints") as (
//   app: any,
// ) => DiscoveredEndpoint[];

// Discover routes registered on the Express app.
const discoveredEndpoints = listEndpoints(app);

// Routes that do not require a bearer token.
// Keep this list aligned with your actual authentication middleware.
const publicEndpoints = new Set([
  "GET /health",
  "GET /v1/health",
  "POST /v1/auth/register",
  "POST /v1/auth/verify-otp",
  "POST /v1/auth/login",
  "POST /v1/auth/refresh",
  "POST /v1/auth/forgot-pin",
  "POST /v1/auth/reset-pin",
  "GET /v1/prices",
  "POST /v1/webhooks/instapay",
  "GET /v1/instapay/status/{reference}",
  "GET /v1/services/popular",
  "GET /v1/services/search",
  "POST /v1/receipts/verify",
  "GET /v1/support/faqs",
  "POST /v1/mock/admin-token",
  "POST /v1/mock/reset",
]);

// Convert Express parameters such as :id into OpenAPI parameters {id}.
function toOpenApiPath(path: string): string {
  return path.replace(/:([a-zA-Z0-9_]+)/g, "{$1}");
}

function getTag(path: string): string {
  const segments = path.split("/").filter(Boolean);

  if (segments.length === 0 || segments[0] !== "v1") {
    return "Health";
  }

  const resource = segments[1] ?? "General";

  return resource.charAt(0).toUpperCase() + resource.slice(1);
}

function getOperationId(method: string, path: string): string {
  return `${method.toLowerCase()}_${path
    .replace(/^\/+/, "")
    .replace(/[{}]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")}`;
}

// Generate OpenAPI paths from discovered Express routes.
const openApiPaths: Record<string, any> = {};

for (const endpoint of discoveredEndpoints) {
  const path = toOpenApiPath(endpoint.path);

  if (!openApiPaths[path]) {
    openApiPaths[path] = {};
  }

  for (const method of endpoint.methods) {
    const httpMethod = method.toLowerCase();
    const routeKey = `${method.toUpperCase()} ${path}`;

    const isPublic = publicEndpoints.has(routeKey);

    const pathParameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
      name: match[1],
      in: "path",
      required: true,
      schema: {
        type: "string",
      },
    }));

    openApiPaths[path][httpMethod] = {
      operationId: getOperationId(method, path),

      summary: `${method.toUpperCase()} ${endpoint.path}`,

      description: isPublic
        ? "Public Payflares mock API endpoint."
        : "Authenticated Payflares mock API endpoint.",

      tags: [getTag(endpoint.path)],

      ...(pathParameters.length > 0 ? { parameters: pathParameters } : {}),

      ...(isPublic ? {} : { security: [{ bearerAuth: [] }] }),

      responses: {
        "200": {
          description: "Successful response.",
        },
        "201": {
          description: "Resource created successfully.",
        },
        "202": {
          description: "Request accepted for processing.",
        },
        "400": {
          description: "Bad request or validation error.",
        },
        "401": {
          description: "Authentication required or token invalid.",
        },
        "403": {
          description: "Insufficient permissions.",
        },
        "404": {
          description: "Resource or route not found.",
        },
        "409": {
          description: "Conflict or duplicate request.",
        },
        "500": {
          description: "Internal server error.",
        },
      },
    };
  }
}

// Complete OpenAPI document.
const openApiSpec = JSON.parse(readFileSync("openapi.generated.json", "utf8"));

// Swagger UI.
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));

// Raw OpenAPI JSON, useful for v0 and other tools.
app.get("/openapi.json", (_req, res) => {
  res.json(openApiSpec);
});

console.log(
  `Swagger discovered ${discoveredEndpoints.length} Express endpoints.`,
);

app.use((_req, res) =>
  res.status(404).json({
    code: "ROUTE_NOT_FOUND",
    message: "No mock route matches this request",
    trace_id: `tr_${randomUUID()}`,
    retryable: false,
  }),
);
app.listen(PORT, () =>
  console.log(`Payflares Mock API running at http://localhost:${PORT}/v1`),
);
