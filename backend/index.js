require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const bodyParser = require("body-parser");
const cors = require("cors");

const { HoldingsModel } = require("./model/HoldingsModel");
const { PositionsModel } = require("./model/PositionsModel");
const { OrdersModel } = require("./model/OrdersModel");
const { Signup, Login } = require("./controllers/AuthController");

const PORT = process.env.PORT || 3002;
const uri = process.env.MONGO_URL;

if (!uri) {
  console.error("FATAL ERROR: MONGO_URL environment variable is not set.");
  process.exit(1);
}

if (!process.env.TOKEN_KEY) {
  console.error("FATAL ERROR: TOKEN_KEY environment variable is not set.");
  process.exit(1);
}

const app = express();

// ── CORS ─────────────────────────────────────────────────────────────────────
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean)
  .concat([
    "http://localhost:3000",
    "http://localhost:3001",
  ]);

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow Postman / curl (no Origin header) and whitelisted origins
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);

// ── Body parsers ──────────────────────────────────────────────────────────────
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// ── Health-check (required by Render / Railway free tier) ────────────────────
app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    dbState: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
  });
});

// ── Auth routes ───────────────────────────────────────────────────────────────
app.post("/signup", Signup);
app.post("/login", Login);

// ── Data routes ───────────────────────────────────────────────────────────────
app.get("/allHoldings", async (req, res) => {
  try {
    const allHoldings = await HoldingsModel.find({});
    res.json(allHoldings);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch holdings", error: err.message });
  }
});

app.get("/allPositions", async (req, res) => {
  try {
    const allPositions = await PositionsModel.find({});
    res.json(allPositions);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch positions", error: err.message });
  }
});

app.get("/allOrders", async (req, res) => {
  try {
    const allOrders = await OrdersModel.find({});
    res.json(allOrders);
  } catch (err) {
    res.status(500).json({ message: "Failed to fetch orders", error: err.message });
  }
});

app.post("/newOrder", async (req, res) => {
  try {
    const { name, qty, price, mode } = req.body;

    if (!name || !qty || !price || !mode) {
      return res.status(400).json({ message: "name, qty, price and mode are required" });
    }
    if (!["BUY", "SELL"].includes(mode)) {
      return res.status(400).json({ message: "mode must be BUY or SELL" });
    }

    const newOrder = new OrdersModel({ name, qty, price, mode });
    await newOrder.save();

    if (mode === "BUY") {
      // Attempt to merge into an existing lot at the same avg price
      const holding = await HoldingsModel.findOne({ name, avg: price });
      if (holding) {
        holding.qty += Number(qty);
        await holding.save();
      } else {
        const newHolding = new HoldingsModel({
          name,
          qty: Number(qty),
          avg: Number(price),
          price: Number(price),
          net: "+0.00%",
          day: "+0.00%",
        });
        await newHolding.save();
      }
    } else {
      // SELL — FIFO strategy
      const holdings = await HoldingsModel.find({ name }).sort({ _id: 1 });
      let remainingQtyToSell = Number(qty);

      for (const holding of holdings) {
        if (remainingQtyToSell <= 0) break;

        if (holding.qty > remainingQtyToSell) {
          holding.qty -= remainingQtyToSell;
          await holding.save();
          remainingQtyToSell = 0;
        } else {
          remainingQtyToSell -= holding.qty;
          await HoldingsModel.deleteOne({ _id: holding._id });
        }
      }
    }

    res.status(201).json({ message: "Order placed successfully!" });
  } catch (err) {
    console.error("Error in /newOrder:", err);
    res.status(500).json({ message: "Error saving order", error: err.message });
  }
});

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ message: "Route not found" });
});

// ── Global error handler ──────────────────────────────────────────────────────
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ message: "Internal server error" });
});

// ── Connect to MongoDB THEN start server ─────────────────────────────────────
mongoose
  .connect(uri)
  .then(() => {
    console.log("✅ MongoDB connected");
    app.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("❌ MongoDB connection failed:", err.message);
    process.exit(1);
  });