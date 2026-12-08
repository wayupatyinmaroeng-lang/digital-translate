const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');
const db = require('./db');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg'
};

// In-Memory Translation Cache (Prevents duplicate requests and rate limits)
const translationCache = new Map();
const MAX_CACHE_SIZE = 2000;

function getCacheKey(text, sl, tl, engine) {
  return `${engine || 'def'}:${sl}:${tl}:${text.trim()}`;
}

function setCache(key, value) {
  if (translationCache.size >= MAX_CACHE_SIZE) {
    const firstKey = translationCache.keys().next().value;
    translationCache.delete(firstKey);
  }
  translationCache.set(key, value);
}

// Clean oral hesitations
function cleanSpokenText(text) {
  if (!text) return '';
  return text
    .replace(/(?:^|[，,、\s])[呃额嗯]+(?:[，,、\s]|$)/g, '，')
    .replace(/^[呃额嗯]+[，,、\s]*/g, '')
    .replace(/[，,、\s]*[呃额嗯]+(?=[a-zA-Z0-9\u4e00-\u9fa5])/g, '')
    .replace(/[，,]{2,}/g, '，')
    .replace(/^[，,]+|[，,]+$/g, '')
    .trim();
}

function normalizeLangCode(code, isTarget = false) {
  if (!code) return isTarget ? 'th' : 'auto';
  const c = code.trim().toLowerCase();
  if (c.startsWith('th')) return 'th';
  if (c.startsWith('en')) return 'en';
  if (c.startsWith('ja')) return 'ja';
  if (c.startsWith('ko')) return 'ko';
  if (c === 'zh-tw' || c === 'zh-hant') return 'zh-TW';
  if (c === 'zh-cn' || c === 'zh-hans') return 'zh-CN';
  if (c.startsWith('zh')) return isTarget ? 'zh-TW' : 'auto';
  return c.split('-')[0];
}

// Helper to make HTTPS requests with timeout
function fetchJson(targetUrl, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
        'Accept': '*/*',
        ...headers
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data) });
        } catch (e) {
          resolve({ status: res.statusCode, raw: data });
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(6000, () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

// Multi-Endpoint Google Translation (Ultra resilient against rate limits)
async function translateWithGoogle(text, sl, tl) {
  const sourceLang = normalizeLangCode(sl, false);
  const targetLang = normalizeLangCode(tl, true);
  const queryText = cleanSpokenText(text) || text;

  const cacheKey = getCacheKey(queryText, sourceLang, targetLang, 'google');
  if (translationCache.has(cacheKey)) {
    return {
      success: true,
      translatedText: translationCache.get(cacheKey),
      sourceText: text,
      sl: sourceLang,
      tl: targetLang,
      cached: true
    };
  }

  let translated = '';

  // 1. Google Chrome Extension Translation API (High limit, fast, stable)
  try {
    const client5Url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(queryText)}`;
    const res1 = await fetchJson(client5Url);
    if (res1.data) {
      if (Array.isArray(res1.data) && typeof res1.data[0] === 'string') {
        translated = res1.data.join('');
      } else if (Array.isArray(res1.data) && Array.isArray(res1.data[0]) && typeof res1.data[0][0] === 'string') {
        translated = res1.data[0][0];
      }
    }
  } catch (err1) {
    // Try next endpoint
  }

  // 2. Google GTX Single Endpoint
  if (!translated) {
    try {
      const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(queryText)}`;
      const res2 = await fetchJson(gtxUrl);
      if (res2.data && Array.isArray(res2.data) && Array.isArray(res2.data[0])) {
        translated = res2.data[0].filter(item => item && item[0]).map(item => item[0]).join('');
      }
    } catch (err2) {
      // Try next endpoint
    }
  }

  // 3. Google Mobile Client Single Endpoint
  if (!translated) {
    try {
      const atUrl = `https://translate.google.com/translate_a/single?client=at&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(queryText)}`;
      const res3 = await fetchJson(atUrl);
      if (res3.data && Array.isArray(res3.data) && Array.isArray(res3.data[0])) {
        translated = res3.data[0].filter(item => item && item[0]).map(item => item[0]).join('');
      }
    } catch (err3) {
      // Try fallback
    }
  }

  // 4. Fallback to MyMemory
  if (!translated) {
    try {
      const fromL = sourceLang === 'auto' ? 'zh-CN' : (sourceLang.startsWith('zh') ? 'zh-CN' : sourceLang);
      const toL = targetLang.startsWith('th') ? 'th' : targetLang;
      const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(queryText)}&langpair=${fromL}|${toL}`;
      const res4 = await fetchJson(mmUrl);
      if (res4.data && res4.data.responseData && res4.data.responseData.translatedText) {
        translated = res4.data.responseData.translatedText;
      }
    } catch (err4) {
      // All failed
    }
  }

  if (translated && translated.trim()) {
    const finalResult = translated.trim();
    setCache(cacheKey, finalResult);
    return {
      success: true,
      translatedText: finalResult,
      sourceText: text,
      sl: sourceLang,
      tl: targetLang
    };
  }

  throw new Error('All translation engines failed to produce output');
}

// Gemini AI Translation
function translateWithGemini(text, sl, tl, apiKey) {
  return new Promise((resolve, reject) => {
    if (!apiKey) return reject(new Error('Gemini API key is required'));

    const sourceLang = normalizeLangCode(sl, false);
    const targetLang = normalizeLangCode(tl, true);
    const cacheKey = getCacheKey(text, sourceLang, targetLang, 'gemini');

    if (translationCache.has(cacheKey)) {
      return resolve({
        success: true,
        translatedText: translationCache.get(cacheKey),
        sourceText: text,
        sl: sourceLang,
        tl: targetLang,
        cached: true
      });
    }

    const payload = JSON.stringify({
      contents: [{
        parts: [{
          text: `You are an expert simultaneous conference interpreter.
Translate the following speech into natural, fluent Thai (ภาษาไทยที่สละสลวย ตรงความหมาย):
"${text}"
Return ONLY the translated sentence, without notes or quotes.`
        }]
      }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 256
      }
    });

    const options = {
      hostname: 'generativelanguage.googleapis.com',
      path: `/v1beta/models/gemini-1.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
            let resText = data.candidates[0].content.parts[0].text.trim().replace(/^["'“](.*)["'”]$/, '$1');
            setCache(cacheKey, resText);
            resolve({
              success: true,
              translatedText: resText,
              sourceText: text,
              sl: sourceLang,
              tl: targetLang,
              engine: 'gemini'
            });
          } else {
            reject(new Error(data.error?.message || 'Invalid Gemini response'));
          }
        } catch (err) {
          reject(err);
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(8000, () => {
      req.destroy();
      reject(new Error('Gemini request timeout'));
    });

    req.write(payload);
    req.end();
  });
}

// Direct Audio Transcription & Translation using Gemini Multimodal Audio
function transcribeAudioWithGemini(audioBase64, mimeType, sl, tl, apiKey) {
  return new Promise((resolve, reject) => {
    if (!apiKey) return reject(new Error('Gemini API key is required'));

    const sourceLang = normalizeLangCode(sl, false);
    const targetLang = normalizeLangCode(tl, true);

    const payload = JSON.stringify({
      contents: [{
        parts: [
          {
            inlineData: {
              mimeType: mimeType || 'audio/webm',
              data: audioBase64
            }
          },
          {
            text: `You are an expert simultaneous conference interpreter for online business meetings (Zoom/Teams/Tencent Meeting).
Listen to this audio chunk from the meeting.
1. Transcribe the spoken words accurately in the original language (${sourceLang}).
2. Translate the meaning accurately and fluently into Thai (${targetLang}).
If the audio contains only silence, music without voice, breathing, or no recognizable speech, return strictly:
{"sourceText": "", "translatedText": ""}
Otherwise return strictly JSON in this format:
{"sourceText": "Original speech text", "translatedText": "คำแปลภาษาไทยที่สละสลวย ตรงความหมาย"}`
          }
        ]
      }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 350,
        responseMimeType: 'application/json'
      }
    });

    const options = {
      hostname: 'generativelanguage.googleapis.com',
      path: `/v1beta/models/gemini-1.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
            const parsed = JSON.parse(data.candidates[0].content.parts[0].text.trim());
            resolve({
              success: true,
              sourceText: parsed.sourceText || '',
              translatedText: parsed.translatedText || ''
            });
          } else {
            resolve({ success: true, sourceText: '', translatedText: '' });
          }
        } catch (err) {
          reject(err);
        }
      });
    });

    req.on('error', reject);
    req.setTimeout(12000, () => {
      req.destroy();
      reject(new Error('Audio transcription timeout'));
    });

    req.write(payload);
    req.end();
  });
}

// Built-in rule-based summary fallback
function generateBuiltInSummary(items) {
  const count = items.length;
  const thaiSentences = items.map(i => i.translatedText || i.sourceText).filter(Boolean);

  let keyPoints = thaiSentences.slice(0, 10).map((s, idx) => `- **ประเด็นที่ ${idx + 1}**: ${s}`).join('\n');
  if (!keyPoints) keyPoints = '- ไม่พบเนื้อหาการประชุมที่บันทึกไว้';

  const summary = `# 📋 สรุปผลการประชุม & แผนงาน (Meeting Summary & Action Plan)

## 1. 🎯 ภาพรวมการประชุม (Meeting Overview)
- มีการสนทนาและแปลข้อความทั้งหมด **${count} ประโยค**
- ช่วงเวลาการประชุม: ${items[0]?.timestamp || '00:00:00'} ถึง ${items[items.length - 1]?.timestamp || '00:00:00'}

## 2. 📌 ประเด็นสำคัญและเนื้อหาที่พูดคุย (Key Discussion Points)
${keyPoints}

## 3. 💡 ข้อสรุปและมติเบื้องต้น (Key Takeaways)
- เนื้อหาการประชุมข้างต้นได้รับการบันทึกและแปลสดตามลำดับเวลา
- ควรนำประเด็นสำคัญไปจัดทำบันทึกการประชุมอย่างเป็นทางการ

## 4. 🚀 แผนงานและสิ่งที่ควรทำต่อไป (Action Plan & Next Steps)
- [ ] ทบทวนประเด็นสำคัญข้างต้นร่วมกับทีมงานที่เกี่ยวข้อง
- [ ] มอบหมายงานและกำหนดผู้รับผิดชอบ (Assignee) ในแต่ละประเด็น
- [ ] ติดตามความคืบหน้าและนัดหมายการประชุมติดตามผล (Follow-up Meeting)

---
> 💡 **แนะนำ**: กรอก **Gemini API Key ฟรี** (ในเมนู Settings) เพื่อให้ AI สรุปสาระสำคัญและช่วยคิดวางแผนงานเชิงกลยุทธ์ได้อย่างลึกซึ้งระดับผู้บริหารฟรี 100%!`;

  return {
    success: true,
    summary,
    itemCount: count,
    engine: 'built-in'
  };
}

// Executive Meeting Summary & Action Planning Engine
function generateMeetingSummary(transcriptItems, apiKey) {
  return new Promise((resolve, reject) => {
    if (!transcriptItems || transcriptItems.length === 0) {
      return reject(new Error('No transcript items to summarize'));
    }

    if (apiKey) {
      const dialogue = transcriptItems.map(item => {
        const time = item.timestamp || '';
        const orig = item.sourceText || '';
        const trans = item.translatedText || '';
        return `[${time}] (ต้นฉบับ): ${orig}\n(คำแปลภาษาไทย): ${trans}`;
      }).join('\n\n');

      const prompt = `You are a top-tier executive Chief of Staff and strategic project manager.
Below is the chronological transcript and Thai translations from a business/online meeting:

---
${dialogue}
---

Please analyze the entire meeting thoroughly and produce a high-impact, professional Executive Meeting Summary and Strategic Action Plan in fluent, clear, and actionable Thai (ภาษาไทยที่สละสลวย ชัดเจน ตรงประเด็น).

Structure your response strictly in Markdown:

# 📋 สรุปผลการประชุม & แผนงานเชิงกลยุทธ์ (Executive Meeting Summary & Action Plan)

## 1. 🎯 ภาพรวมและเป้าหมายหลักของการประชุม (Meeting Overview)
- สรุปวัตถุประสงค์และภาพรวมหลัก 2-3 บรรทัด

## 2. 📌 สาระสำคัญและประเด็นที่อภิปราย (Key Discussion Points)
- แยกเป็นหัวข้อย่อยและระบุรายละเอียดสำคัญที่พูดคุยกัน

## 3. 💡 ข้อสรุปและมติที่ประชุม (Key Decisions & Alignments)
- สิ่งที่ตกลงร่วมกัน หรือมติสำคัญของที่ประชุม

## 4. 🚀 แผนงานและสิ่งที่ต้องทำต่อไป (Action Plan & Next Steps)
- ตารางหรือรายการงานที่ต้องทำต่อ (Action Items)
- ฝ่าย/ผู้รับผิดชอบที่เกี่ยวข้อง (Assignee / Department)
- เป้าหมายและกำหนดเวลาที่แนะนำ (Timeline / Milestone)

## 5. 🧠 คำแนะนำเชิงกลยุทธ์จาก AI (AI Strategic Recommendations)
- สิ่งที่ควรระวัง ความเสี่ยงที่อาจเกิดขึ้น หรือไอเดียต่อยอดเพื่อขับเคลื่อนงานให้บรรลุเป้าหมาย`;

      const payload = JSON.stringify({
        contents: [{
          parts: [{ text: prompt }]
        }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 2048
        }
      });

      const options = {
        hostname: 'generativelanguage.googleapis.com',
        path: `/v1beta/models/gemini-1.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      };

      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            if (data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
              const summaryMarkdown = data.candidates[0].content.parts[0].text.trim();
              return resolve({
                success: true,
                summary: summaryMarkdown,
                itemCount: transcriptItems.length,
                engine: 'gemini-ai'
              });
            }
            throw new Error(data.error?.message || 'Invalid Gemini response');
          } catch (err) {
            resolve(generateBuiltInSummary(transcriptItems));
          }
        });
      });

      req.on('error', () => resolve(generateBuiltInSummary(transcriptItems)));
      req.setTimeout(20000, () => {
        req.destroy();
        resolve(generateBuiltInSummary(transcriptItems));
      });

      req.write(payload);
      return req.end();
    }

    resolve(generateBuiltInSummary(transcriptItems));
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 15 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getAuthToken(req) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers['cookie'] || '';
  const match = cookieHeader.match(/(?:^|;\s*)dt_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function getRequestUser(req) {
  const token = getAuthToken(req);
  if (!token) return null;
  return db.getUserByToken(token);
}

function isProOrOwner(user) {
  return Boolean(user && (user.role === 'owner' || user.plan === 'pro'));
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    return res.end();
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // ==========================================
  // Authentication & User Account Routes
  // ==========================================
  if (pathname === '/api/auth/register' && req.method === 'POST') {
    try {
      const { name, email, password } = await readJsonBody(req);
      if (!name || !email || !password || password.length < 6) {
        return sendJson(res, 400, { error: 'กรุณากรอกชื่อ อีเมล และรหัสผ่าน (อย่างน้อย 6 ตัวอักษร)' });
      }
      const user = db.createUser({ name, email, password });
      const token = db.createSession(user.id);
      res.setHeader('Set-Cookie', `dt_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      return sendJson(res, 200, { success: true, token, user });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'สมัครสมาชิกไม่สำเร็จ' });
    }
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const { email, password } = await readJsonBody(req);
      if (!email || !password) {
        return sendJson(res, 400, { error: 'กรุณากรอกอีเมลและรหัสผ่าน' });
      }
      const user = db.authenticateUser(email, password);
      if (!user) {
        return sendJson(res, 401, { error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
      }
      const token = db.createSession(user.id);
      res.setHeader('Set-Cookie', `dt_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      return sendJson(res, 200, { success: true, token, user });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'เข้าสู่ระบบไม่สำเร็จ' });
    }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = getAuthToken(req);
    db.deleteSession(token);
    res.setHeader('Set-Cookie', 'dt_session=; Path=/; HttpOnly; Max-Age=0');
    return sendJson(res, 200, { success: true });
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = getRequestUser(req);
    return sendJson(res, 200, { authenticated: Boolean(user), user });
  }

  // ==========================================
  // PRO Upgrade & License Redemption Routes
  // ==========================================
  if (pathname === '/api/pro/redeem' && req.method === 'POST') {
    const user = getRequestUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบก่อนเปิดใช้งาน License Key' });
    }
    try {
      const { code } = await readJsonBody(req);
      const updatedUser = db.redeemLicenseKey(user.id, code);
      return sendJson(res, 200, { success: true, user: updatedUser });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'ไม่สามารถใช้งาน License Key ได้' });
    }
  }

  if (pathname === '/api/pro/checkout' && req.method === 'POST') {
    const user = getRequestUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบก่อนสมัครแพ็กเกจ PRO' });
    }
    try {
      const { packageType } = await readJsonBody(req);
      const durationMap = {
        monthly: 30,
        yearly: 365,
        lifetime: 0
      };
      const days = durationMap[packageType] !== undefined ? durationMap[packageType] : 30;
      const updatedUser = db.upgradeUserPlan(user.id, 'pro', days);
      return sendJson(res, 200, { success: true, user: updatedUser });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'อัปเกรด PRO ไม่สำเร็จ' });
    }
  }

  // ==========================================
  // Owner Admin Dashboard Routes
  // ==========================================
  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    const user = getRequestUser(req);
    if (!user || user.role !== 'owner') {
      return sendJson(res, 403, { error: 'สำหรับเจ้าของระบบ (Owner) เท่านั้น' });
    }
    return sendJson(res, 200, { success: true, ...db.getAdminOverview() });
  }

  if (pathname === '/api/admin/users/plan' && req.method === 'POST') {
    const user = getRequestUser(req);
    if (!user || user.role !== 'owner') {
      return sendJson(res, 403, { error: 'สำหรับเจ้าของระบบ (Owner) เท่านั้น' });
    }
    try {
      const { userId, plan, durationDays } = await readJsonBody(req);
      const updated = db.upgradeUserPlan(userId, plan === 'pro' ? 'pro' : 'free', durationDays ?? 30);
      return sendJson(res, 200, { success: true, user: updated });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/admin/keys/generate' && req.method === 'POST') {
    const user = getRequestUser(req);
    if (!user || user.role !== 'owner') {
      return sendJson(res, 403, { error: 'สำหรับเจ้าของระบบ (Owner) เท่านั้น' });
    }
    try {
      const { count, durationDays } = await readJsonBody(req);
      const keys = db.createLicenseKeys(count || 1, durationDays ?? 30);
      return sendJson(res, 200, { success: true, keys });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/translate') {
    const reqUser = getRequestUser(req);
    if (req.method === 'POST') {
      try {
        const { text, sl, tl, engine, geminiApiKey } = await readJsonBody(req);
        if (!text || !text.trim()) {
          return sendJson(res, 400, { error: 'Text is required' });
        }

        let result;
        if (engine === 'gemini' && geminiApiKey && isProOrOwner(reqUser)) {
          try {
            result = await translateWithGemini(text, sl, tl, geminiApiKey);
          } catch (geminiErr) {
            console.warn('Gemini failed, using Google fallback:', geminiErr.message);
            result = await translateWithGoogle(text, sl, tl);
          }
        } else {
          result = await translateWithGoogle(text, sl, tl);
        }

        try { db.incrementUserTranslations(reqUser?.id, sl, tl, result.engine || engine); } catch (e) {}
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { error: err.message || 'Translation failed' });
      }
    } else if (req.method === 'GET') {
      const { text, sl, tl, engine, geminiApiKey } = parsedUrl.query;
      if (!text || !text.trim()) {
        return sendJson(res, 400, { error: 'Text is required' });
      }

      const run = async () => {
        if (engine === 'gemini' && geminiApiKey && isProOrOwner(reqUser)) {
          try {
            return await translateWithGemini(text, sl, tl, geminiApiKey);
          } catch (e) {
            return await translateWithGoogle(text, sl, tl);
          }
        }
        return await translateWithGoogle(text, sl, tl);
      };

      run()
        .then(result => {
          try { db.incrementUserTranslations(reqUser?.id, sl, tl, result.engine || engine); } catch (e) {}
          sendJson(res, 200, result);
        })
        .catch(err => {
          sendJson(res, 500, { error: err.message || 'Translation failed' });
        });
    }
    return;
  }

  // Direct Audio Transcription Route (from System / Meeting Audio stream - PRO)
  if (pathname === '/api/transcribe-audio' && req.method === 'POST') {
    const reqUser = getRequestUser(req);
    if (!isProOrOwner(reqUser)) {
      return sendJson(res, 403, { error: 'PRO_REQUIRED', message: 'ฟีเจอร์ถอดเสียงประชุม AI สำหรับสมาชิก PRO เท่านั้น' });
    }
    try {
      const { audioBase64, mimeType, sl, tl, geminiApiKey } = await readJsonBody(req);
      if (!audioBase64) {
        return sendJson(res, 400, { error: 'Audio data is required' });
      }

      const result = await transcribeAudioWithGemini(audioBase64, mimeType, sl, tl, geminiApiKey);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Audio transcription failed' });
    }
  }

  // Meeting Summary & Action Planning Route (PRO)
  if (pathname === '/api/summarize-meeting' && req.method === 'POST') {
    const reqUser = getRequestUser(req);
    if (!isProOrOwner(reqUser)) {
      return sendJson(res, 403, { error: 'PRO_REQUIRED', message: 'ฟีเจอร์สรุปการประชุมและแผนงาน AI สำหรับสมาชิก PRO เท่านั้น' });
    }
    try {
      const { transcriptItems, geminiApiKey } = await readJsonBody(req);
      if (!transcriptItems || !Array.isArray(transcriptItems) || transcriptItems.length === 0) {
        return sendJson(res, 400, { error: 'No transcript items to summarize' });
      }

      const result = await generateMeetingSummary(transcriptItems, geminiApiKey);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Summarization failed' });
    }
  }

  if (pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ status: 'ok', time: new Date().toISOString() }));
  }

  let reqPath = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
        return;
      }
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    });
  });
});

server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`  Digital Translate (SaaS & SQLite Edition) is running!`);
  console.log(`  Access URL: http://localhost:${PORT}`);
  console.log(`  Owner Login: owner@digitaltranslate.com / Owner@2026`);
  console.log(`=======================================================`);
});
