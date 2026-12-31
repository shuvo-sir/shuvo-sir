import fs from "node:fs";
import path from "node:path";
import express from "express";
import { generateCards } from "./lib/generate.js";

const app = express();
const PORT = 3000;
const HOST = "0.0.0.0";
const ASSETS_DIR = path.resolve("assets");
const PUBLIC_DIR = path.resolve("public");
const ALLOWED_SVGS = new Set(["avatar.svg", "stats.svg", "contributions.svg"]);
const GH_USER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;

app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/cards", (_req, res) => {
  const user = process.env.GH_USER || "shuvo-sir";
  const cards = [...ALLOWED_SVGS].map((file) => {
    const filePath = path.join(ASSETS_DIR, file);
    const exists = fs.existsSync(filePath);
    const updatedAt = exists ? fs.statSync(filePath).mtime.toISOString() : null;
    return {
      file,
      url: `/assets/${file}`,
      exists,
      updatedAt,
    };
  });
  res.json({
    user,
    canGenerate: Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN),
    cards,
  });
});

app.post("/api/generate", async (req, res) => {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    return res.status(400).json({
      error: "GH_TOKEN is not configured on the server. Showing the committed SVG cards.",
    });
  }
  const requestedUser =
    typeof req.body?.user === "string" ? req.body.user.trim() : process.env.GH_USER || "shuvo-sir";
  if (!GH_USER_RE.test(requestedUser)) {
    return res.status(400).json({ error: "Invalid GitHub username" });
  }
  try {
    const files = await generateCards({
      user: requestedUser,
      token,
      outDir: ASSETS_DIR,
    });
    return res.json({ ok: true, user: requestedUser, files });
  } catch (err) {
    console.error("[generate] failed:", err);
    return res.status(500).json({ error: err?.message || "Failed to generate SVG cards" });
  }
});

app.get("/assets/:file", (req, res) => {
  const { file } = req.params;
  if (!ALLOWED_SVGS.has(file)) {
    return res.status(404).send("Not found");
  }
  const fullPath = path.join(ASSETS_DIR, file);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).send("SVG card not found");
  }
  res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  return res.sendFile(fullPath);
});

app.use(express.static(PUBLIC_DIR));

app.get("*", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
