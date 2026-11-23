// Oddiy xabarlar devori serveri — tashqi kutubxonalarsiz.
// Ishga tushirish: node server.js  →  http://localhost:3000
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, "messages.json");
const PAGE_FILE = path.join(__dirname, "index.html");
const MAX_NAME = 40;
const MAX_TEXT = 1000;
const MAX_MESSAGES = 1000;
const COOLDOWN_MS = 10 * 1000; // bir IP dan 10 soniyada bitta xabar

let messages = [];
try {
  messages = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
} catch {
  messages = [];
}

function save() {
  fs.writeFile(DATA_FILE, JSON.stringify(messages, null, 2), (err) => {
    if (err) console.error("Saqlashda xato:", err);
  });
}

const lastPost = new Map();

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  // HEAD so'rovi GET kabi javob oladi, faqat tanasiz (Node tanani o'zi tashlab yuboradi)
  const isRead = req.method === "GET" || req.method === "HEAD";

  if (isRead && url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(PAGE_FILE).pipe(res);
    return;
  }

  if (isRead && url.pathname === "/api/messages") {
    sendJson(res, 200, messages);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/messages") {
    const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress;
    const now = Date.now();
    if (now - (lastPost.get(ip) || 0) < COOLDOWN_MS) {
      sendJson(res, 429, { error: "Biroz kuting va qayta urinib ko'ring." });
      return;
    }

    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 10000) req.destroy();
    });
    req.on("end", () => {
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        sendJson(res, 400, { error: "Noto'g'ri so'rov." });
        return;
      }
      const name = String(data.name || "").trim().slice(0, MAX_NAME) || "Anonim";
      const text = String(data.text || "").trim().slice(0, MAX_TEXT);
      if (!text) {
        sendJson(res, 400, { error: "Xabar bo'sh bo'lmasligi kerak." });
        return;
      }
      const msg = { id: crypto.randomUUID(), name, text, time: now };
      messages.unshift(msg);
      if (messages.length > MAX_MESSAGES) messages.length = MAX_MESSAGES;
      lastPost.set(ip, now);
      save();
      sendJson(res, 201, msg);
    });
    return;
  }

  sendJson(res, 404, { error: "Topilmadi" });
});

server.listen(PORT, () => {
  console.log(`Sayt ishlayapti: http://localhost:${PORT}`);
});
