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
const MAX_MESSAGES = 10000;
const COOLDOWN_MS = 1000; // bir IP dan 1 soniyada bitta xabar
const UPLOAD_DIR = path.join(__dirname, "uploads");
const MAX_FILE = 100 * 1024 * 1024; // bitta fayl: 200 MB
const MAX_BODY = 4 * 1024 * 1024; // so'rov tanasi (fayl base64 bo'lib yuboriladi)

// Istalgan tur qabul qilinadi. Faqat rasmlar brauzerda ko'rsatiladi; qolgan barcha fayllar
// yuklab olinadi (HTML/SVG kabi fayllar sayt domenida ishlamasligi uchun).
const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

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

// Xabar ro'yxatdan chiqarilganda biriktirilgan faylni ham o'chiramiz.
function removeUpload(msg) {
  if (!msg.file) return;
  fs.unlink(path.join(UPLOAD_DIR, path.basename(msg.file.url)), () => {});
}

const lastPost = new Map();

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// Mijoz yuborgan data: URL dan faylni tekshirib, diskka yozadi.
function parseFile(file) {
  const m = /^data:([^;,]*)(?:;[^,]*)?;base64,([A-Za-z0-9+/]+=*)$/.exec(String(file.data || ""));
  if (!m) return { error: "Fayl noto'g'ri formatda." };
  const buf = Buffer.from(m[2], "base64");
  if (!buf.length) return { error: "Fayl bo'sh." };
  if (buf.length > MAX_FILE) return { error: "Fayl hajmi 2 MB dan oshmasligi kerak." };
  const type =
    m[1].length <= 100 && /^[\w.+-]+\/[\w.+-]+$/.test(m[1]) ? m[1].toLowerCase() : "application/octet-stream";

  // Diskdagi nom tasodifiy; foydalanuvchi bergan nom faqat ko'rsatish uchun saqlanadi.
  const original =
    path.basename(String(file.name || "")).replace(/[\x00-\x1f"\\]/g, "").trim().slice(0, 100) || "fayl";
  const ext = path.extname(original).toLowerCase();
  const id = crypto.randomUUID() + (/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "");
  fs.writeFileSync(path.join(UPLOAD_DIR, id), buf);
  return { attachment: { url: "/uploads/" + id, name: original, type, size: buf.length } };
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

  if (isRead && url.pathname.startsWith("/uploads/")) {
    // Faqat xabarga biriktirilgan fayllar beriladi.
    const entry = messages.find((m) => m.file && m.file.url === url.pathname);
    if (!entry) {
      sendJson(res, 404, { error: "Topilmadi" });
      return;
    }
    const { type, name } = entry.file;
    const stream = fs.createReadStream(path.join(UPLOAD_DIR, path.basename(entry.file.url)));
    stream.once("error", () => {
      if (!res.headersSent) sendJson(res, 404, { error: "Topilmadi" });
      else res.destroy();
    });
    stream.once("open", () => {
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Disposition": `${INLINE_TYPES.has(type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=31536000, immutable",
      });
      stream.pipe(res);
    });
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
      if (body.length > MAX_BODY) req.destroy();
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
      let attachment = null;
      if (data.file) {
        const result = parseFile(data.file);
        if (result.error) {
          sendJson(res, 400, { error: result.error });
          return;
        }
        attachment = result.attachment;
      }
      if (!text && !attachment) {
        sendJson(res, 400, { error: "Xabar yoki fayl bo'lishi kerak." });
        return;
      }

      const msg = { id: crypto.randomUUID(), name, text, time: now };
      if (attachment) msg.file = attachment;
      messages.unshift(msg);
      if (messages.length > MAX_MESSAGES) {
        for (const old of messages.splice(MAX_MESSAGES)) removeUpload(old);
      }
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
