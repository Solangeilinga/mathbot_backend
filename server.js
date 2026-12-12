// server.js — Point d'entrée du backend MathBot (Express + PostgreSQL)
require("dotenv").config();

const express = require("express");
const helmet = require("helmet");
const cors = require("cors");

const authRoutes = require("./routes/auth");
const chatRoutes = require("./routes/chat");
const memoryRoutes = require("./routes/memory");
const ttsRoutes = require("./routes/tts");
const progressionRoutes = require("./routes/progression");
const examRoutes = require("./routes/exam");
const subjectRoutes = require("./routes/subject");
const exerciseRoutes = require("./routes/exercise");
const billingRoutes = require("./routes/billing");\nconst adminRoutes = require("./routes/admin");
const { sweepExpiredAiReservations } = require("./lib/aiCredits");

const app = express();
const PORT = process.env.PORT || 5000;

app.use(helmet());

const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim());

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("Non autorisé par CORS."));
    },
    credentials: true,
  })
);

// SebPay signe le corps HTTP brut du webhook : conserver les octets avant JSON.parse.
app.use(express.json({
  limit: "15mb",
  verify(req, res, buf) {
    // Le corps brut n'est conservé que pour le webhook qui vérifie sa signature.
    if (req.originalUrl.split("?")[0] === "/api/billing/webhook") {
      req.rawBody = Buffer.from(buf);
    }
  },
}));

app.get("/api/health", (req, res) => res.json({ status: "ok", time: new Date().toISOString() }));

app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/memory", memoryRoutes);
app.use("/api/tts", ttsRoutes);
app.use("/api/progression", progressionRoutes);
app.use("/api/exam", examRoutes);
app.use("/api/subject", subjectRoutes);
app.use("/api/exercise", exerciseRoutes);
app.use("/api/billing", billingRoutes);\napp.use("/api/admin", adminRoutes);

app.use((req, res) => res.status(404).json({ error: "Route introuvable." }));

app.use((err, req, res, next) => {
  if (err.message === "Non autorisé par CORS.") {
    return res.status(403).json({ error: err.message });
  }
  console.error("❌ Erreur non gérée :", err);
  const isDev = process.env.NODE_ENV !== "production";
  return res.status(500).json({ error: isDev ? err.message : "Erreur serveur." });
});

app.listen(PORT, () => {
  console.log("🦉 MathBot API en écoute sur http://localhost:" + PORT);

  // Récupère aussi les réservations abandonnées si le processus précédent a crashé.
  const recoverReservations = () => {
    sweepExpiredAiReservations()
      .then((count) => {
        if (count > 0) console.warn("[ai-credits] réservations abandonnées régularisées :", count);
      })
      .catch((err) => console.error("[ai-credits] récupération des réservations impossible :", err.message));
  };
  recoverReservations();
  const recoveryInterval = setInterval(recoverReservations, 60 * 1000);
  recoveryInterval.unref?.();
});
