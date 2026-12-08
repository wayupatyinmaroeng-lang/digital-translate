/**
 * Digital Translate - Real-time AI Translation & SaaS Core Engine
 */

// Application State
const state = {
  user: null,
  authToken: localStorage.getItem('dt_auth_token') || '',
  isRecording: false,
  isPaused: false,
  audioSource: 'mic', // 'mic' or 'system'
  activeSide: 'left', // 'left' (e.g., Thai) or 'right' (e.g., Chinese)
  autoTts: localStorage.getItem('transync_auto_tts') !== 'false', // Default ON for auto reading
  timerSeconds: 0,
  timerInterval: null,
  engine: localStorage.getItem('transync_engine') || 'google',
  geminiApiKey: localStorage.getItem('transync_gemini_key') || '',
  
  // Left Panel Config (Thai -> Chinese Traditional/Simplified)
  left: {
    sourceLang: localStorage.getItem('transync_left_source') || 'th-TH',
    targetLang: localStorage.getItem('transync_left_target') || 'zh-TW',
    feed: []
  },
  
  // Right Panel Config (Chinese -> Thai)
  right: {
    sourceLang: localStorage.getItem('transync_right_source') || 'zh',
    targetLang: localStorage.getItem('transync_right_target') || 'th-TH',
    feed: []
  },
  
  audioStream: null,
  audioContext: null,
  analyser: null,
  animFrameId: null
};

// DOM References
const recordBtn = document.getElementById('recordBtn');
const pauseBtn = document.getElementById('pauseBtn');
const sessionTimer = document.getElementById('sessionTimer');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');

const leftFeed = document.getElementById('leftFeed');
const rightFeed = document.getElementById('rightFeed');
const leftEmpty = document.getElementById('leftEmpty');
const rightEmpty = document.getElementById('rightEmpty');

const leftMicBtn = document.getElementById('leftMicBtn');
const rightMicBtn = document.getElementById('rightMicBtn');
const leftTtsBtn = document.getElementById('leftTtsBtn');
const rightTtsBtn = document.getElementById('rightTtsBtn');
const leftSwapBtn = document.getElementById('leftSwapBtn');
const rightSwapBtn = document.getElementById('rightSwapBtn');
const leftModelLabel = document.getElementById('leftModelLabel');
const rightModelLabel = document.getElementById('rightModelLabel');

const sourceSelectorBtn = document.getElementById('sourceSelectorBtn');
const sourceMenu = document.getElementById('sourceMenu');
const currentSourceLabel = document.getElementById('currentSourceLabel');

const manualInput = document.getElementById('manualInput');
const manualSendBtn = document.getElementById('manualSendBtn');
const manualDirectionSelect = document.getElementById('manualDirectionSelect');

const settingsBtn = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const engineSelect = document.getElementById('engineSelect');
const geminiKeyGroup = document.getElementById('geminiKeyGroup');
const geminiApiKeyInput = document.getElementById('geminiApiKeyInput');

const clearBtn = document.getElementById('clearBtn');
const exportBtn = document.getElementById('exportBtn');
const pipBtn = document.getElementById('pipBtn');
const pipWindow = document.getElementById('pipWindow');
const closePipBtn = document.getElementById('closePipBtn');

// Waveform & VU Meter
const waveformCanvas = document.getElementById('waveformCanvas');
const canvasCtx = waveformCanvas ? waveformCanvas.getContext('2d') : null;
const vuBars = document.querySelectorAll('.vu-bar');

// Speech Recognition Instance
let recognition = null;
let interimDebounceTimer = null;
let currentInterimCard = null;

// Normalize Language Tag for Translation Engines
function getEngineLangCode(langCode) {
  if (!langCode) return 'auto';
  if (langCode === 'zh-TW') return 'zh-TW'; // Chinese Traditional
  if (langCode === 'zh-CN') return 'zh-CN'; // Chinese Simplified
  if (langCode === 'zh') return 'zh';       // Chinese Auto
  if (langCode.startsWith('th')) return 'th';
  if (langCode.startsWith('en')) return 'en';
  if (langCode.startsWith('ja')) return 'ja';
  if (langCode.startsWith('ko')) return 'ko';
  return langCode.split('-')[0];
}

function getDisplayPill(langCode) {
  if (langCode === 'zh-TW') return 'zh-TW';
  if (langCode === 'zh-CN') return 'zh-CN';
  if (langCode === 'zh') return 'zh';
  return langCode.split('-')[0];
}

// Update UI Labels
function updateHeaderLabels() {
  document.getElementById('leftLangSourceText').textContent = getDisplayPill(state.left.sourceLang);
  document.getElementById('leftLangTargetText').textContent = getDisplayPill(state.left.targetLang);
  document.getElementById('rightLangSourceText').textContent = getDisplayPill(state.right.sourceLang);
  document.getElementById('rightLangTargetText').textContent = getDisplayPill(state.right.targetLang);

  const aiModelBtn = document.getElementById('aiModelBtn');
  const aiModelBtnText = document.getElementById('aiModelBtnText');
  if (aiModelBtn && aiModelBtnText) {
    if (state.engine === 'gemini') {
      aiModelBtn.classList.add('active');
      aiModelBtnText.textContent = 'AI Mode: เปิดใช้งาน (แปลตรงเป๊ะ)';
    } else {
      aiModelBtn.classList.remove('active');
      aiModelBtnText.textContent = 'AI Mode: ปิดอยู่ (คลิกเปิด)';
    }
  }

  const engineName = state.engine === 'gemini' 
    ? 'Current Model: Gemini Flash 2.0 (AI Realtime Interpreter)' 
    : 'Current Model: Google Smart Realtime (Free)';
  if (leftModelLabel) leftModelLabel.textContent = engineName;
  if (rightModelLabel) rightModelLabel.textContent = engineName;
}

// Smart Sentence Buffer Accumulator (Assembles full conversational sentences)
let accumulatedSentence = '';
let sentenceFinalizeTimer = null;
const SENTENCE_PAUSE_DELAY = 1500; // 1.5 seconds of silence = finalize complete sentence

function appendToSentenceBuffer(chunk, config, targetFeed) {
  if (!chunk || !chunk.trim()) return;

  const trimmed = chunk.trim();
  const isChinese = config.sourceLang.startsWith('zh');

  if (!accumulatedSentence) {
    accumulatedSentence = trimmed;
  } else {
    // Avoid duplicate chunks if Web Speech API repeats
    if (accumulatedSentence.endsWith(trimmed)) {
      // Already ends with this exact chunk
    } else {
      if (isChinese) {
        accumulatedSentence += trimmed;
      } else {
        accumulatedSentence += ' ' + trimmed;
      }
    }
  }

  // Update live preview with accumulated sentence
  renderInterimTranscript(accumulatedSentence, config, targetFeed);

  // Check for natural sentence terminators
  const hasSentenceTerminator = /[。？！.?!]$/.test(accumulatedSentence.trim());
  const isClauseLong = isChinese ? accumulatedSentence.length >= 25 : accumulatedSentence.split(/\s+/).length >= 12;

  if (sentenceFinalizeTimer) {
    clearTimeout(sentenceFinalizeTimer);
    sentenceFinalizeTimer = null;
  }

  if (hasSentenceTerminator || (isClauseLong && /[，,、;；]$/.test(accumulatedSentence.trim()))) {
    // Natural end reached, commit sentence now!
    commitAccumulatedSentence(config, targetFeed);
  } else {
    // Wait for speaker to finish thought
    sentenceFinalizeTimer = setTimeout(() => {
      commitAccumulatedSentence(config, targetFeed);
    }, SENTENCE_PAUSE_DELAY);
  }
}

function commitAccumulatedSentence(config, targetFeed) {
  if (sentenceFinalizeTimer) {
    clearTimeout(sentenceFinalizeTimer);
    sentenceFinalizeTimer = null;
  }

  const fullSentence = accumulatedSentence.trim();
  accumulatedSentence = '';

  if (!fullSentence) return;

  // Discard isolated single filler sounds (呃, 嗯, 啊)
  if (/^[呃额嗯啊呀.。,，]+$/.test(fullSentence)) return;

  // Translate the FULL, coherent sentence!
  handleFinalTranscript(fullSentence, config, targetFeed);
}

// Initialize Speech Recognition
function initSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    alert('เบราว์เซอร์นี้ไม่รองรับ Web Speech API แนะนำให้ใช้งานบน Google Chrome หรือ Microsoft Edge เพื่อความเสถียรสูงสุดครับ');
    return null;
  }

  const rec = new SpeechRecognition();
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onstart = () => {
    updateStatus('listening', 'Listening...');
  };

  rec.onresult = (event) => {
    if (state.isPaused) return;

    let interimTranscript = '';
    let finalTranscript = '';

    for (let i = event.resultIndex; i < event.results.length; ++i) {
      const transcript = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        finalTranscript += transcript;
      } else {
        interimTranscript += transcript;
      }
    }

    const currentConfig = state.activeSide === 'left' ? state.left : state.right;
    const targetFeed = state.activeSide === 'left' ? leftFeed : rightFeed;

    // Show live interim words combined with already accumulated sentence
    if (interimTranscript) {
      const isChinese = currentConfig.sourceLang.startsWith('zh');
      const livePreview = accumulatedSentence 
        ? (isChinese ? accumulatedSentence + interimTranscript : accumulatedSentence + ' ' + interimTranscript)
        : interimTranscript;
      renderInterimTranscript(livePreview, currentConfig, targetFeed);

      // Keep sentence buffer alive while actively speaking
      if (sentenceFinalizeTimer) {
        clearTimeout(sentenceFinalizeTimer);
        sentenceFinalizeTimer = setTimeout(() => {
          commitAccumulatedSentence(currentConfig, targetFeed);
        }, SENTENCE_PAUSE_DELAY);
      }
    }

    // Accumulate finished speech fragments into a full coherent sentence
    if (finalTranscript.trim()) {
      appendToSentenceBuffer(finalTranscript, currentConfig, targetFeed);
    }
  };

  rec.onerror = (event) => {
    console.warn('Speech recognition event:', event.error);
    if (event.error === 'not-allowed') {
      alert('⚠️ เบราว์เซอร์ถูกบล็อกไม่ให้เข้าถึงไมโครโฟน!\n\nกรุณาคลิกที่รูป "ไอคอนแม่กุญแจ" หรือ "การตั้งค่าเว็บไซต์" หน้าช่อง URL ด้านบนซ้าย แล้วปรับ Microphone เป็น "Allow (อนุญาต)" ครับ');
      stopRecording();
    } else if (event.error === 'audio-capture') {
      alert('⚠️ ตรวจพบปัญหาไมโครโฟนในคอมพิวเตอร์!\n\nคอมพิวเตอร์ไม่พบสัญญาณเสียงจากไมค์ อาจเกิดจาก:\n1. ไมค์ถูกกดปุ่ม Mute หรือปิดสวิตช์อยู่\n2. ระดับเสียงไมค์ใน Windows ถูกปิดหรือตั้งไว้ที่ 0%\n3. ดับเบิลคลิกไฟล์ "fix-mic.bat" ในโฟลเดอร์โปรแกรมเพื่อเปิดหน้าต่างตั้งค่าไมค์ได้ทันทีครับ');
      stopRecording();
    }
  };

  rec.onend = () => {
    // If still supposed to record, auto restart
    if (state.isRecording && !state.isPaused) {
      try {
        const activeLang = state.activeSide === 'left' ? state.left.sourceLang : state.right.sourceLang;
        rec.lang = activeLang === 'zh' ? 'zh-TW' : activeLang;
        rec.start();
      } catch (e) {
        // Already started or busy
      }
    } else if (!state.isRecording) {
      updateStatus('ready', 'Ready');
    }
  };

  return rec;
}

// Client-side Translation Cache
const clientTranslationCache = new Map();
const MAX_CLIENT_CACHE = 1000;

function getClientCache(key) {
  return clientTranslationCache.get(key);
}

function setClientCache(key, val) {
  if (clientTranslationCache.size >= MAX_CLIENT_CACHE) {
    const first = clientTranslationCache.keys().next().value;
    clientTranslationCache.delete(first);
  }
  clientTranslationCache.set(key, val);
}

// Translate Function (Multi-Tier Resilient Engine - Never Fails)
async function translateText(text, sourceLang, targetLang) {
  if (!text || !text.trim()) return '';

  const clean = text.trim();
  const sl = getEngineLangCode(sourceLang);
  const tl = getEngineLangCode(targetLang);
  const cacheKey = `${state.engine}:${sl}:${tl}:${clean}`;

  if (getClientCache(cacheKey)) {
    return getClientCache(cacheKey);
  }

  const payload = {
    text: clean,
    sl,
    tl,
    engine: state.engine,
    geminiApiKey: state.geminiApiKey
  };

  // 1. Direct Gemini API call if enabled and API Key is provided
  if (state.engine === 'gemini' && state.geminiApiKey) {
    try {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${encodeURIComponent(state.geminiApiKey)}`;
      const geminiRes = await fetch(geminiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `You are an expert simultaneous conference interpreter. Translate the following speech from ${sl} to natural, fluent Thai (ภาษาไทยที่สละสลวย ตรงความหมาย): "${clean}". Return ONLY the translated Thai sentence without notes or quotes.`
            }]
          }]
        })
      });
      if (geminiRes.ok) {
        const geminiData = await geminiRes.json();
        if (geminiData.candidates && geminiData.candidates[0]?.content?.parts?.[0]?.text) {
          const res = geminiData.candidates[0].content.parts[0].text.trim().replace(/^["'“](.*)["'”]$/, '$1');
          setClientCache(cacheKey, res);
          return res;
        }
      }
    } catch (gErr) {
      console.warn('Direct Gemini call failed, falling back:', gErr);
    }
  }

  // 2. Local Node Proxy (/api/translate or http://localhost:3000/api/translate)
  const serverUrls = ['/api/translate', 'http://localhost:3000/api/translate', 'http://127.0.0.1:3000/api/translate'];
  for (const serverUrl of serverUrls) {
    try {
      const res = await fetch(serverUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.translatedText && data.translatedText.trim()) {
          const resText = data.translatedText.trim();
          setClientCache(cacheKey, resText);
          return resText;
        }
      }
    } catch (e) {
      // Continue to next endpoint
    }
  }

  // 3. Fallback: Google Chrome Extension API directly from browser
  try {
    const fromL = sl.startsWith('zh') ? 'zh-TW' : sl.split('-')[0];
    const toL = tl.startsWith('th') ? 'th' : tl.split('-')[0];
    const chromeApiUrl = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${encodeURIComponent(fromL)}&tl=${encodeURIComponent(toL)}&q=${encodeURIComponent(clean)}`;
    const cRes = await fetch(chromeApiUrl);
    if (cRes.ok) {
      const cData = await cRes.json();
      if (Array.isArray(cData) && typeof cData[0] === 'string') {
        const resText = cData.join('').trim();
        setClientCache(cacheKey, resText);
        return resText;
      }
    }
  } catch (cErr) {
    // Continue to fallback
  }

  // 4. Fallback: MyMemory CORS-enabled Translation API (Works directly from browser/file://)
  try {
    const fromLang = sl.startsWith('zh') ? 'zh-CN' : sl.split('-')[0];
    const toLang = tl.startsWith('th') ? 'th' : tl.split('-')[0];
    const myMemoryUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=${encodeURIComponent(fromLang)}|${encodeURIComponent(toLang)}`;
    
    const mmRes = await fetch(myMemoryUrl);
    if (mmRes.ok) {
      const mmData = await mmRes.json();
      if (mmData.responseData && mmData.responseData.translatedText) {
        let resText = mmData.responseData.translatedText.trim();
        const txt = document.createElement('textarea');
        txt.innerHTML = resText;
        const finalVal = txt.value.trim();
        setClientCache(cacheKey, finalVal);
        return finalVal;
      }
    }
  } catch (mmErr) {
    console.warn('MyMemory fallback failed:', mmErr);
  }

  return ''; // Return empty string rather than Chinese text so it triggers retry
}

// Render Interim (Streaming / Real-time)
function renderInterimTranscript(rawText, config, targetFeed) {
  if (state.activeSide === 'left' && leftEmpty) leftEmpty.style.display = 'none';
  if (state.activeSide === 'right' && rightEmpty) rightEmpty.style.display = 'none';

  if (!currentInterimCard) {
    currentInterimCard = document.createElement('div');
    currentInterimCard.className = 'transcript-item interim';
    currentInterimCard.innerHTML = `
      <div class="item-top-row">
        <span class="timestamp">${formatTime(state.timerSeconds)}</span>
        <span class="interim-indicator"></span>
      </div>
      <div class="source-text">${escapeHtml(rawText)}</div>
      <div class="translated-text">กำลังแปล...</div>
    `;
    targetFeed.appendChild(currentInterimCard);
    targetFeed.scrollTop = targetFeed.scrollHeight;
  } else {
    const sourceEl = currentInterimCard.querySelector('.source-text');
    if (sourceEl) sourceEl.textContent = rawText;
  }

  updatePip(rawText, 'กำลังแปล...');

  // Debounced translation for live interim preview (800ms avoids spamming API)
  clearTimeout(interimDebounceTimer);
  interimDebounceTimer = setTimeout(async () => {
    updateStatus('translating', 'Translating...');
    const translated = await translateText(rawText, config.sourceLang, config.targetLang);
    if (currentInterimCard && translated) {
      const transEl = currentInterimCard.querySelector('.translated-text');
      if (transEl) transEl.textContent = translated;
      updatePip(rawText, translated);
    }
    updateStatus('listening', 'Listening...');
  }, 800);
}

// Handle Final Sentence
async function handleFinalTranscript(text, config, targetFeed) {
  if (currentInterimCard) {
    currentInterimCard.remove();
    currentInterimCard = null;
  }

  const timestamp = formatTime(state.timerSeconds);
  const itemId = Date.now();
  const item = {
    id: itemId,
    timestamp,
    sourceText: text,
    translatedText: 'กำลังแปล...',
    side: state.activeSide,
    sourceLang: config.sourceLang,
    targetLang: config.targetLang
  };

  config.feed.push(item);

  // Render finalized card immediately with placeholder
  const card = document.createElement('div');
  card.className = 'transcript-item';
  card.dataset.id = item.id;
  card.innerHTML = `
    <div class="item-top-row">
      <span class="timestamp">${timestamp}</span>
      <div class="item-actions">
        <button class="item-btn btn-tts" title="อ่านออกเสียง (Speak)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>
        </button>
        <button class="item-btn btn-copy" title="คัดลอก (Copy)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
        </button>
      </div>
    </div>
    <div class="source-text">${escapeHtml(text)}</div>
    <div class="translated-text">กำลังแปล...</div>
  `;

  targetFeed.appendChild(card);
  targetFeed.scrollTop = targetFeed.scrollHeight;

  // Asynchronous translation with automatic retry
  updateStatus('translating', 'Translating...');
  let translated = await translateText(text, config.sourceLang, config.targetLang);

  if (!translated || translated === text) {
    // Retry once after 600ms if failed
    await new Promise(r => setTimeout(r, 600));
    translated = await translateText(text, config.sourceLang, config.targetLang);
  }

  updateStatus('listening', 'Listening...');

  if (translated) {
    item.translatedText = translated;
    const transEl = card.querySelector('.translated-text');
    if (transEl) transEl.textContent = translated;
    updatePip(text, translated);

    if (state.autoTts) {
      speakText(translated, config.targetLang);
    }
  } else {
    // If all failed, show waiting state
    const transEl = card.querySelector('.translated-text');
    if (transEl) transEl.textContent = '[กำลังรอการเชื่อมต่อใหม่...]';
  }

  // Hook actions
  const ttsBtn = card.querySelector('.btn-tts');
  ttsBtn.addEventListener('click', () => speakText(item.translatedText, config.targetLang, true));

  const copyBtn = card.querySelector('.btn-copy');
  copyBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(`${text}\n${item.translatedText}`);
    copyBtn.style.color = '#10b981';
    setTimeout(() => { copyBtn.style.color = ''; }, 1000);
  });
}

// Speech Synthesis Continuous Queue (Plays all sentences without cutting off)
const ttsQueue = [];
let isSpeakingTts = false;
const activeUtterances = new Set(); // Prevent Chrome garbage collection bug

function getBestVoiceForLang(targetLang) {
  if (!window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  const code = (targetLang || 'th').toLowerCase();
  const prefix = code.split('-')[0];

  // Try exact match (e.g. th-TH)
  let voice = voices.find(v => v.lang.toLowerCase() === code || v.lang.toLowerCase().replace('_', '-') === code);
  if (voice) return voice;

  // Try prefix match (e.g. th)
  voice = voices.find(v => v.lang.toLowerCase().startsWith(prefix));
  if (voice) return voice;

  return null;
}

// Pre-load voices on startup
if (typeof window !== 'undefined' && window.speechSynthesis) {
  window.speechSynthesis.onvoiceschanged = () => {
    window.speechSynthesis.getVoices();
  };
}

function processTtsQueue() {
  if (!window.speechSynthesis || isSpeakingTts || ttsQueue.length === 0) return;

  const item = ttsQueue.shift();
  if (!item || !item.text || !item.text.trim()) {
    return processTtsQueue();
  }

  isSpeakingTts = true;
  const utterance = new SpeechSynthesisUtterance(item.text.trim());
  const normalizedLang = item.lang.startsWith('th') ? 'th-TH' : (item.lang.startsWith('zh') ? 'zh-TW' : item.lang);
  utterance.lang = normalizedLang;
  utterance.rate = 1.05;
  utterance.pitch = 1.0;

  const voice = getBestVoiceForLang(normalizedLang);
  if (voice) utterance.voice = voice;

  // Keep reference to prevent GC in Chrome
  activeUtterances.add(utterance);

  const finishSpeech = () => {
    activeUtterances.delete(utterance);
    isSpeakingTts = false;
    setTimeout(processTtsQueue, 80);
  };

  utterance.onend = finishSpeech;
  utterance.onerror = (e) => {
    console.warn('TTS playback error:', e);
    finishSpeech();
  };

  // Chrome resume hack if engine paused
  if (window.speechSynthesis.paused) {
    window.speechSynthesis.resume();
  }

  window.speechSynthesis.speak(utterance);
}

function speakText(text, lang, clearQueue = false) {
  if (!window.speechSynthesis || !text || !text.trim()) return;

  if (clearQueue) {
    window.speechSynthesis.cancel();
    ttsQueue.length = 0;
    activeUtterances.clear();
    isSpeakingTts = false;
  }

  ttsQueue.push({ text: text.trim(), lang: lang || 'th-TH' });
  processTtsQueue();
}

// Direct Meeting Audio Recording & AI Multimodal Transcription
let meetingMediaRecorder = null;

function startMeetingAudioRecorder(stream) {
  if (!window.MediaRecorder || !stream) return;
  try {
    const audioTrack = stream.getAudioTracks()[0];
    if (!audioTrack) return;

    const audioStream = new MediaStream([audioTrack]);
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') 
      ? 'audio/webm;codecs=opus' 
      : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4');

    meetingMediaRecorder = new MediaRecorder(audioStream, { mimeType, audioBitsPerSecond: 64000 });

    meetingMediaRecorder.ondataavailable = async (e) => {
      if (!state.isRecording || state.isPaused) return;
      if (e.data && e.data.size > 2500) {
        const blob = e.data;
        const reader = new FileReader();
        reader.onloadend = async () => {
          if (!state.isRecording || state.isPaused) return;
          const base64Audio = reader.result.split(',')[1];
          const config = state.activeSide === 'left' ? state.left : state.right;
          const targetFeed = state.activeSide === 'left' ? leftFeed : rightFeed;

          try {
            const res = await fetch('/api/transcribe-audio', {
              method: 'POST',
              headers: authHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({
                audioBase64: base64Audio,
                mimeType,
                sl: config.sourceLang,
                tl: config.targetLang,
                geminiApiKey: state.geminiApiKey
              })
            });

            if (res.ok) {
              const data = await res.json();
              if (data.sourceText && data.sourceText.trim()) {
                appendToSentenceBuffer(data.sourceText.trim(), config, targetFeed);
              }
            }
          } catch (err) {
            console.warn('Meeting audio transcribe error:', err);
          }
        };
        reader.readAsDataURL(blob);
      }
    };

    meetingMediaRecorder.start(4500); // 4.5 second continuous meeting slices
  } catch (err) {
    console.warn('Failed to start meeting media recorder:', err);
  }
}

function handleDirectMeetingTranscript(sourceText, translatedText, config, targetFeed) {
  if (state.activeSide === 'left' && leftEmpty) leftEmpty.style.display = 'none';
  if (state.activeSide === 'right' && rightEmpty) rightEmpty.style.display = 'none';

  const timestamp = formatTime(state.timerSeconds);
  const item = {
    id: Date.now(),
    timestamp,
    sourceText,
    translatedText: translatedText || sourceText,
    side: state.activeSide,
    sourceLang: config.sourceLang,
    targetLang: config.targetLang
  };

  config.feed.push(item);

  const card = document.createElement('div');
  card.className = 'transcript-item';
  card.dataset.id = item.id;
  card.innerHTML = `
    <div class="item-top-row">
      <span class="timestamp">${timestamp}</span>
      <div class="item-actions">
        <button class="item-btn btn-tts" title="อ่านออกเสียง (Speak)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>
        </button>
        <button class="item-btn btn-copy" title="คัดลอก (Copy)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
        </button>
      </div>
    </div>
    <div class="source-text">${escapeHtml(sourceText)}</div>
    <div class="translated-text">${escapeHtml(translatedText || sourceText)}</div>
  `;

  targetFeed.appendChild(card);
  targetFeed.scrollTop = targetFeed.scrollHeight;
  updatePip(sourceText, translatedText);

  if (state.autoTts && translatedText) {
    speakText(translatedText, config.targetLang);
  }

  const ttsBtn = card.querySelector('.btn-tts');
  ttsBtn.addEventListener('click', () => speakText(item.translatedText, config.targetLang, true));

  const copyBtn = card.querySelector('.btn-copy');
  copyBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(`${sourceText}\n${item.translatedText}`);
    copyBtn.style.color = '#10b981';
    setTimeout(() => { copyBtn.style.color = ''; }, 1000);
  });
}

// Audio Stream & Visualizer
async function startAudioCapture() {
  try {
    if (state.audioSource === 'system') {
      state.audioStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });

      // Verify audio track is captured
      const audioTracks = state.audioStream.getAudioTracks();
      if (!audioTracks || audioTracks.length === 0) {
        alert('⚠️ ไม่พบสัญญาณเสียงจากระบบ!\n\nตอนที่เบราว์เซอร์เปิดหน้าต่างให้เลือกหน้าจอ กรุณาติ๊กเครื่องหมายถูกที่ช่อง "แชร์เสียงของระบบ (Share system audio)" ที่มุมล่างซ้ายด้วยครับ');
        stopRecording();
        return;
      }

      // If Gemini Key is present, launch direct audio stream interpretation
      if (state.geminiApiKey) {
        startMeetingAudioRecorder(state.audioStream);
      }
    } else {
      // For Microphone: disable aggressive echo cancellation so that speaker sound
      // from the room/laptop won't be filtered out as echo
      state.audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true
        }
      });
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    state.audioContext = new AudioCtx();
    const sourceNode = state.audioContext.createMediaStreamSource(state.audioStream);
    state.analyser = state.audioContext.createAnalyser();
    state.analyser.fftSize = 64;
    sourceNode.connect(state.analyser);

    startVisualizer();
  } catch (err) {
    console.error('Audio capture error:', err);
  }
}

function stopAudioCapture() {
  if (meetingMediaRecorder) {
    try {
      if (meetingMediaRecorder.state !== 'inactive') meetingMediaRecorder.stop();
    } catch (e) {}
    meetingMediaRecorder = null;
  }
  if (state.animFrameId) cancelAnimationFrame(state.animFrameId);
  if (state.audioStream) {
    state.audioStream.getTracks().forEach(t => t.stop());
    state.audioStream = null;
  }
  if (state.audioContext && state.audioContext.state !== 'closed') {
    state.audioContext.close();
    state.audioContext = null;
  }
  resetVisualizer();
}

// Visualizer Waveform Canvas & VU Bars
function startVisualizer() {
  if (!state.analyser || !waveformCanvas) return;

  const bufferLength = state.analyser.frequencyBinCount;
  const dataArray = new Uint8Array(bufferLength);

  function draw() {
    state.animFrameId = requestAnimationFrame(draw);
    state.analyser.getByteFrequencyData(dataArray);

    let sum = 0;
    for (let i = 0; i < bufferLength; i++) {
      sum += dataArray[i];
    }
    const avg = sum / bufferLength;

    const activeBars = Math.round((avg / 255) * vuBars.length * 1.8);
    vuBars.forEach((bar, idx) => {
      if (idx < activeBars) {
        bar.classList.add('active');
        bar.style.height = `${Math.min(16, 4 + idx * 2)}px`;
      } else {
        bar.classList.remove('active');
        bar.style.height = '4px';
      }
    });

    if (canvasCtx) {
      canvasCtx.clearRect(0, 0, waveformCanvas.width, waveformCanvas.height);
      const w = waveformCanvas.width;
      const h = waveformCanvas.height;
      const centerY = h / 2;

      canvasCtx.lineWidth = 2;
      canvasCtx.strokeStyle = '#f59e0b';
      canvasCtx.beginPath();

      const sliceWidth = w / bufferLength;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        const v = (dataArray[i] / 255.0) * 1.5;
        const y = centerY + (Math.sin(i + Date.now() / 200) * (v * (h / 2.2)));

        if (i === 0) {
          canvasCtx.moveTo(x, y);
        } else {
          canvasCtx.lineTo(x, y);
        }
        x += sliceWidth;
      }
      canvasCtx.stroke();
    }
  }

  draw();
}

function resetVisualizer() {
  vuBars.forEach(b => {
    b.classList.remove('active');
    b.style.height = '4px';
  });
  if (canvasCtx && waveformCanvas) {
    canvasCtx.clearRect(0, 0, waveformCanvas.width, waveformCanvas.height);
    canvasCtx.lineWidth = 1;
    canvasCtx.strokeStyle = '#33333f';
    canvasCtx.beginPath();
    canvasCtx.moveTo(0, waveformCanvas.height / 2);
    canvasCtx.lineTo(waveformCanvas.width, waveformCanvas.height / 2);
    canvasCtx.stroke();
  }
}

// Start / Stop Recording
async function startRecording() {
  if (!recognition) {
    recognition = initSpeechRecognition();
  }
  if (!recognition) return;

  state.isRecording = true;
  state.isPaused = false;
  recordBtn.classList.add('recording');

  await startAudioCapture();

  const activeLang = state.activeSide === 'left' ? state.left.sourceLang : state.right.sourceLang;
  recognition.lang = activeLang === 'zh' ? 'zh-TW' : activeLang;

  try {
    recognition.start();
  } catch (e) {}

  state.timerInterval = setInterval(() => {
    if (!state.isPaused) {
      state.timerSeconds++;
      sessionTimer.textContent = formatTime(state.timerSeconds);
    }
  }, 1000);

  updateStatus('listening', 'Listening...');
}

function stopRecording() {
  const currentConfig = state.activeSide === 'left' ? state.left : state.right;
  const targetFeed = state.activeSide === 'left' ? leftFeed : rightFeed;
  commitAccumulatedSentence(currentConfig, targetFeed);

  state.isRecording = false;
  state.isPaused = false;
  recordBtn.classList.remove('recording');

  if (recognition) {
    try { recognition.stop(); } catch (e) {}
  }

  stopAudioCapture();

  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }

  if (currentInterimCard) {
    currentInterimCard.remove();
    currentInterimCard = null;
  }

  updateStatus('ready', 'Ready');

  // Auto popup summary & action plan if there are recorded translations and user is PRO/Owner!
  const totalItems = state.left.feed.length + state.right.feed.length;
  if (totalItems >= 2 && isProUser()) {
    setTimeout(() => {
      generateAndShowMeetingSummary(true);
    }, 1200);
  }
}

function updateStatus(type, text) {
  statusPill.className = `status-pill ${type}`;
  statusText.textContent = text;
}

function formatTime(totalSeconds) {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function setActiveSide(side) {
  const currentConfig = state.activeSide === 'left' ? state.left : state.right;
  const targetFeed = state.activeSide === 'left' ? leftFeed : rightFeed;
  commitAccumulatedSentence(currentConfig, targetFeed);

  state.activeSide = side;
  if (side === 'left') {
    leftMicBtn.classList.add('active');
    rightMicBtn.classList.remove('active');
  } else {
    rightMicBtn.classList.add('active');
    leftMicBtn.classList.remove('active');
  }

  if (state.isRecording && recognition) {
    try {
      recognition.stop();
      setTimeout(() => {
        if (state.isRecording) {
          const activeLang = side === 'left' ? state.left.sourceLang : state.right.sourceLang;
          recognition.lang = activeLang === 'zh' ? 'zh-TW' : activeLang;
          recognition.start();
        }
      }, 150);
    } catch (e) {}
  }
}

function updatePip(source, target) {
  const pipSource = document.getElementById('pipSource');
  const pipTarget = document.getElementById('pipTarget');
  if (pipSource) pipSource.textContent = source;
  if (pipTarget) pipTarget.textContent = target;
}

// Event Listeners
recordBtn.addEventListener('click', () => {
  if (state.isRecording) {
    stopRecording();
  } else {
    startRecording();
  }
});

pauseBtn.addEventListener('click', () => {
  if (!state.isRecording) return;
  state.isPaused = !state.isPaused;
  if (state.isPaused) {
    pauseBtn.style.color = '#f59e0b';
    updateStatus('ready', 'Paused');
  } else {
    pauseBtn.style.color = '';
    updateStatus('listening', 'Listening...');
  }
});

leftMicBtn.addEventListener('click', () => setActiveSide('left'));
rightMicBtn.addEventListener('click', () => setActiveSide('right'));

// Swap Language directions
leftSwapBtn.addEventListener('click', () => {
  const temp = state.left.sourceLang;
  state.left.sourceLang = state.left.targetLang;
  state.left.targetLang = temp;
  updateHeaderLabels();
  if (state.activeSide === 'left' && state.isRecording) setActiveSide('left');
});

rightSwapBtn.addEventListener('click', () => {
  const temp = state.right.sourceLang;
  state.right.sourceLang = state.right.targetLang;
  state.right.targetLang = temp;
  updateHeaderLabels();
  if (state.activeSide === 'right' && state.isRecording) setActiveSide('right');
});

// Audio Source Dropdown
sourceSelectorBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  sourceMenu.classList.toggle('show');
});

document.addEventListener('click', () => {
  sourceMenu.classList.remove('show');
});

sourceMenu.querySelectorAll('.dropdown-item').forEach(item => {
  item.addEventListener('click', () => {
    if (item.dataset.source === 'system' && !requireProFeature('ดักเสียง System Audio / Meeting')) {
      sourceMenu.classList.remove('show');
      return;
    }
    sourceMenu.querySelectorAll('.dropdown-item').forEach(i => i.classList.remove('active'));
    item.classList.add('active');
    state.audioSource = item.dataset.source;
    currentSourceLabel.textContent = state.audioSource === 'system' ? 'System Audio' : 'Microphone';
    sourceMenu.classList.remove('show');

    if (state.isRecording) {
      stopRecording();
      startRecording();
    }
  });
});

// Manual Input Translation
async function handleManualSubmit() {
  const text = manualInput.value.trim();
  if (!text) return;
  manualInput.value = '';

  const dir = manualDirectionSelect.value;
  let sourceLang = 'zh';
  let targetLang = 'th-TH';

  if (dir === 'zh-th') {
    sourceLang = 'zh'; targetLang = 'th-TH';
  } else if (dir === 'zhTW-th') {
    sourceLang = 'zh-TW'; targetLang = 'th-TH';
  } else if (dir === 'th-zh') {
    sourceLang = 'th-TH'; targetLang = 'zh-CN';
  } else if (dir === 'th-zhTW') {
    sourceLang = 'th-TH'; targetLang = 'zh-TW';
  } else if (dir === 'en-th') {
    sourceLang = 'en-US'; targetLang = 'th-TH';
  } else if (dir === 'th-en') {
    sourceLang = 'th-TH'; targetLang = 'en-US';
  }

  const isLeft = sourceLang.startsWith('th');
  const targetFeed = isLeft ? leftFeed : rightFeed;
  const config = isLeft ? state.left : state.right;

  if (isLeft && leftEmpty) leftEmpty.style.display = 'none';
  if (!isLeft && rightEmpty) rightEmpty.style.display = 'none';

  await handleFinalTranscript(text, { sourceLang, targetLang, feed: config.feed }, targetFeed);
}

manualSendBtn.addEventListener('click', handleManualSubmit);
manualInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleManualSubmit();
});

// Clear All
clearBtn.addEventListener('click', () => {
  if (confirm('คุณต้องการล้างประวัติการแปลทั้งหมดใช่หรือไม่?')) {
    state.left.feed = [];
    state.right.feed = [];
    leftFeed.innerHTML = '';
    rightFeed.innerHTML = '';
    if (leftEmpty) { leftFeed.appendChild(leftEmpty); leftEmpty.style.display = 'flex'; }
    if (rightEmpty) { rightFeed.appendChild(rightEmpty); rightEmpty.style.display = 'flex'; }
  }
});

// Export Transcripts (.txt)
exportBtn.addEventListener('click', () => {
  if (!requireProFeature('ส่งออกไฟล์บันทึกการแปล (Export)')) return;
  const allItems = [...state.left.feed, ...state.right.feed].sort((a, b) => a.id - b.id);
  if (allItems.length === 0) {
    alert('ยังไม่มีข้อมูลการแปลสำหรับบันทึก');
    return;
  }

  let textContent = `=== Transync AI Translation Log ===\n`;
  textContent += `Generated: ${new Date().toLocaleString()}\n\n`;

  allItems.forEach((item) => {
    textContent += `[${item.timestamp}] (${item.sourceLang} ➔ ${item.targetLang})\n`;
    textContent += `Original:   ${item.sourceText}\n`;
    textContent += `Translated: ${item.translatedText}\n\n`;
  });

  const blob = new Blob([textContent], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `transync_transcript_${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
});

// Settings Modal
settingsBtn.addEventListener('click', () => {
  // Sync state to inputs
  document.getElementById('leftSourceSelect').value = state.left.sourceLang;
  document.getElementById('leftTargetSelect').value = state.left.targetLang;
  document.getElementById('rightSourceSelect').value = state.right.sourceLang;
  document.getElementById('rightTargetSelect').value = state.right.targetLang;
  engineSelect.value = state.engine;
  geminiApiKeyInput.value = state.geminiApiKey;
  geminiKeyGroup.style.display = state.engine === 'gemini' ? 'flex' : 'none';

  settingsModal.classList.add('show');
});

engineSelect.addEventListener('change', () => {
  geminiKeyGroup.style.display = engineSelect.value === 'gemini' ? 'flex' : 'none';
});

closeSettingsBtn.addEventListener('click', () => {
  settingsModal.classList.remove('show');
});

saveSettingsBtn.addEventListener('click', () => {
  state.left.sourceLang = document.getElementById('leftSourceSelect').value;
  state.left.targetLang = document.getElementById('leftTargetSelect').value;
  state.right.sourceLang = document.getElementById('rightSourceSelect').value;
  state.right.targetLang = document.getElementById('rightTargetSelect').value;

  state.engine = engineSelect.value;
  state.geminiApiKey = geminiApiKeyInput.value.trim();

  localStorage.setItem('transync_left_source', state.left.sourceLang);
  localStorage.setItem('transync_left_target', state.left.targetLang);
  localStorage.setItem('transync_right_source', state.right.sourceLang);
  localStorage.setItem('transync_right_target', state.right.targetLang);
  localStorage.setItem('transync_engine', state.engine);
  localStorage.setItem('transync_gemini_key', state.geminiApiKey);

  state.autoTts = document.getElementById('autoTtsToggle').checked;
  localStorage.setItem('transync_auto_tts', state.autoTts ? 'true' : 'false');
  updateTtsButtons();

  const fontSize = document.getElementById('fontSizeSelect').value;
  document.documentElement.style.setProperty('--transcript-font-size', fontSize);

  updateHeaderLabels();
  settingsModal.classList.remove('show');
});

// AI Model Button Toggle
const aiModelBtn = document.getElementById('aiModelBtn');
if (aiModelBtn) {
  aiModelBtn.addEventListener('click', () => {
    if (!requireProFeature('โหมด AI Interpreter')) return;
    if (state.engine === 'gemini') {
      state.engine = 'google';
      localStorage.setItem('transync_engine', 'google');
      updateHeaderLabels();
    } else {
      if (!state.geminiApiKey) {
        settingsModal.classList.add('show');
        engineSelect.value = 'gemini';
        geminiKeyGroup.style.display = 'flex';
        geminiApiKeyInput.focus();
      } else {
        state.engine = 'gemini';
        localStorage.setItem('transync_engine', 'gemini');
        updateHeaderLabels();
      }
    }
  });
}

// PiP Toggle
pipBtn.addEventListener('click', () => {
  if (!requireProFeature('หน้าต่างคำบรรยายลอย (Floating PiP)')) return;
  pipWindow.style.display = pipWindow.style.display === 'none' ? 'block' : 'none';
});

closePipBtn.addEventListener('click', () => {
  pipWindow.style.display = 'none';
});

// TTS Button Controls (Panel speaker icons toggle Auto TTS)
function updateTtsButtons() {
  if (leftTtsBtn) {
    leftTtsBtn.classList.toggle('active', state.autoTts);
    leftTtsBtn.title = state.autoTts 
      ? 'การอ่านออกเสียงอัตโนมัติ: เปิดอยู่ (คลิกเพื่อปิด)' 
      : 'การอ่านออกเสียงอัตโนมัติ: ปิดอยู่ (คลิกเพื่อเปิด)';
  }
  if (rightTtsBtn) {
    rightTtsBtn.classList.toggle('active', state.autoTts);
    rightTtsBtn.title = state.autoTts 
      ? 'การอ่านออกเสียงอัตโนมัติ: เปิดอยู่ (คลิกเพื่อปิด)' 
      : 'การอ่านออกเสียงอัตโนมัติ: ปิดอยู่ (คลิกเพื่อเปิด)';
  }
  const autoTtsToggle = document.getElementById('autoTtsToggle');
  if (autoTtsToggle) {
    autoTtsToggle.checked = state.autoTts;
  }
}

function toggleAutoTts() {
  state.autoTts = !state.autoTts;
  localStorage.setItem('transync_auto_tts', state.autoTts ? 'true' : 'false');
  updateTtsButtons();

  if (state.autoTts) {
    speakText('เปิดการอ่านออกเสียงแล้ว', 'th-TH', true);
  } else {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    ttsQueue.length = 0;
    activeUtterances.clear();
    isSpeakingTts = false;
  }
}

if (leftTtsBtn) leftTtsBtn.addEventListener('click', toggleAutoTts);
if (rightTtsBtn) rightTtsBtn.addEventListener('click', toggleAutoTts);

// Meeting Audio Guide Modal Listeners
const meetingGuideBtn = document.getElementById('meetingGuideBtn');
const meetingGuideModal = document.getElementById('meetingGuideModal');
const closeMeetingGuideBtn = document.getElementById('closeMeetingGuideBtn');
const confirmMeetingGuideBtn = document.getElementById('confirmMeetingGuideBtn');

if (meetingGuideBtn && meetingGuideModal) {
  meetingGuideBtn.addEventListener('click', () => {
    meetingGuideModal.classList.add('show');
  });
}
if (closeMeetingGuideBtn && meetingGuideModal) {
  closeMeetingGuideBtn.addEventListener('click', () => {
    meetingGuideModal.classList.remove('show');
  });
}
if (confirmMeetingGuideBtn && meetingGuideModal) {
  confirmMeetingGuideBtn.addEventListener('click', () => {
    meetingGuideModal.classList.remove('show');
  });
}

// ==========================================
// Meeting Summary & Action Planning Logic
// ==========================================
let currentMeetingSummaryMarkdown = '';

// Markdown to Clean HTML Renderer
function renderMarkdownToHtml(md) {
  if (!md) return '';

  let html = md
    // Escape standard HTML entities
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    // Headers
    .replace(/^### (.*$)/gim, '<h3>$1</h3>')
    .replace(/^## (.*$)/gim, '<h2>$1</h2>')
    .replace(/^# (.*$)/gim, '<h1>$1</h1>')
    // Bold & Italic
    .replace(/\*\*\*(.*?)\*\*\*/gim, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.*?)\*\*/gim, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/gim, '<em>$1</em>')
    // Lists
    .replace(/^\s*-\s+(.*$)/gim, '<li>$1</li>')
    .replace(/^\s*\*\s+(.*$)/gim, '<li>$1</li>')
    // Blockquotes
    .replace(/^\> (.*$)/gim, '<blockquote>$1</blockquote>')
    // Horizontal rule
    .replace(/^(?:---|\*\*\*|___)\s*$/gim, '<hr style="border:0;border-top:1px solid #333;margin:16px 0;" />')
    // Line breaks
    .replace(/\n\n+/g, '</p><p>')
    .replace(/\n/g, '<br/>');

  // Wrap loose <li> tags into <ul>
  html = html.replace(/(<li>.*?<\/li>)+/gs, (match) => `<ul style="margin: 8px 0 14px 20px; line-height: 1.6;">${match}</ul>`);

  return `<div class="summary-rendered">${html}</div>`;
}

// Generate & Display Meeting Summary Modal
async function generateAndShowMeetingSummary(isAuto = false) {
  const summaryModal = document.getElementById('summaryModal');
  const summaryLoading = document.getElementById('summaryLoading');
  const summaryContent = document.getElementById('summaryContent');

  if (!summaryModal || !summaryLoading || !summaryContent) return;

  // Gather transcript items from both panels
  const allItems = [...state.left.feed, ...state.right.feed];
  if (allItems.length === 0) {
    if (!isAuto) {
      alert('ยังไม่มีข้อมูลการแปลหรือบทสนทนาจากการประชุมครับ\n\nกรุณาเริ่มกดฟังการประชุมหรือพูดคุยเพื่อแปลภาษาก่อน จึงจะสามารถสร้างบทสรุปและแผนงานได้ครับ');
    }
    return;
  }

  // Open modal
  summaryModal.classList.add('show');
  summaryLoading.style.display = 'block';
  summaryContent.style.display = 'none';

  try {
    const res = await fetch('/api/summarize-meeting', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        transcriptItems: allItems,
        geminiApiKey: state.geminiApiKey || ''
      })
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Server responded with status ${res.status}`);
    }

    const data = await res.json();
    currentMeetingSummaryMarkdown = data.summary || '';

    // Render content
    summaryContent.innerHTML = renderMarkdownToHtml(currentMeetingSummaryMarkdown);
    summaryLoading.style.display = 'none';
    summaryContent.style.display = 'block';

  } catch (err) {
    console.error('Failed to generate summary:', err);
    summaryLoading.style.display = 'none';
    summaryContent.style.display = 'block';
    summaryContent.innerHTML = `
      <div style="text-align: center; padding: 24px 10px;">
        <div style="font-size: 28px; margin-bottom: 10px;">⚠️</div>
        <div style="color: #ef4444; font-weight: 600; margin-bottom: 6px;">ไม่สามารถสร้างสรุปการประชุมได้ในขณะนี้</div>
        <div style="color: #a1a1aa; font-size: 13px; margin-bottom: 16px;">${err.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อ'}</div>
        <button class="btn-primary" onclick="generateAndShowMeetingSummary(false)" style="display: inline-block;">ลองใหม่อีกครั้ง</button>
      </div>
    `;
  }
}

// Download Handlers
function downloadWordDoc() {
  if (!currentMeetingSummaryMarkdown) {
    alert('ยังไม่มีเนื้อหาสรุปการประชุมให้ดาวน์โหลด');
    return;
  }

  const renderedHtml = renderMarkdownToHtml(currentMeetingSummaryMarkdown);
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 5).replace(':', '-');
  const filename = `สรุปการประชุมและแผนงาน_${dateStr}_${timeStr}.doc`;

  const wordContent = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head>
      <meta charset='utf-8'>
      <title>สรุปผลการประชุม & แผนงานเชิงกลยุทธ์</title>
      <style>
        body { font-family: 'TH Sarabun New', 'Angsana New', 'Cordia New', sans-serif; font-size: 16pt; line-height: 1.5; color: #000; }
        h1 { font-size: 24pt; color: #1e3a8a; border-bottom: 2px solid #1e3a8a; padding-bottom: 6px; margin-bottom: 16px; }
        h2 { font-size: 19pt; color: #1d4ed8; margin-top: 18px; margin-bottom: 8px; }
        h3 { font-size: 16pt; color: #2563eb; margin-top: 14px; margin-bottom: 6px; }
        ul { margin: 6px 0 12px 24px; }
        li { margin-bottom: 4px; }
        p { margin: 8px 0; }
        strong { color: #111827; }
        .footer-note { font-size: 11pt; color: #6b7280; border-top: 1px solid #d1d5db; margin-top: 30px; padding-top: 8px; }
      </style>
    </head>
    <body>
      ${renderedHtml}
      <div class="footer-note">เอกสารนี้สร้างโดยระบบแปลภาษาและสรุปการประชุมอัจฉริยะ Transync AI (Local Edition) เมื่อ ${now.toLocaleString('th-TH')}</div>
    </body>
    </html>
  `;

  const blob = new Blob(['\ufeff', wordContent], { type: 'application/msword;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function downloadMarkdownFile() {
  if (!currentMeetingSummaryMarkdown) {
    alert('ยังไม่มีเนื้อหาสรุปการประชุมให้ดาวน์โหลด');
    return;
  }

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 5).replace(':', '-');
  const filename = `สรุปการประชุมและแผนงาน_${dateStr}_${timeStr}.md`;

  const blob = new Blob([currentMeetingSummaryMarkdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function printSummaryPdf() {
  if (!currentMeetingSummaryMarkdown) {
    alert('ยังไม่มีเนื้อหาสรุปการประชุมให้พิมพ์');
    return;
  }

  const renderedHtml = renderMarkdownToHtml(currentMeetingSummaryMarkdown);
  const printWin = window.open('', '_blank', 'width=850,height=900');
  if (!printWin) {
    alert('กรุณาอนุญาตป๊อปอัป (Allow Popups) เพื่อสั่งพิมพ์หรือบันทึกเป็น PDF');
    return;
  }

  printWin.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>สรุปผลการประชุม & แผนงานเชิงกลยุทธ์</title>
      <style>
        body {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Thai", Helvetica, Arial, sans-serif;
          color: #111827;
          line-height: 1.6;
          padding: 30px 40px;
          max-width: 800px;
          margin: 0 auto;
        }
        h1 { font-size: 22px; color: #1e3a8a; border-bottom: 2px solid #e5e7eb; padding-bottom: 8px; margin-bottom: 18px; }
        h2 { font-size: 17px; color: #1d4ed8; margin-top: 20px; margin-bottom: 8px; }
        h3 { font-size: 15px; color: #2563eb; margin-top: 14px; margin-bottom: 6px; }
        ul { padding-left: 24px; margin: 8px 0 14px 0; }
        li { margin-bottom: 5px; }
        p { margin: 8px 0; }
        @media print {
          body { padding: 0; }
        }
      </style>
    </head>
    <body>
      ${renderedHtml}
      <script>
        window.onload = function() {
          window.print();
        };
      </script>
    </body>
    </html>
  `);
  printWin.document.close();
}

async function copySummaryText() {
  if (!currentMeetingSummaryMarkdown) {
    alert('ยังไม่มีเนื้อหาสรุปการประชุมให้คัดลอก');
    return;
  }

  try {
    await navigator.clipboard.writeText(currentMeetingSummaryMarkdown);
    const copyBtnText = document.getElementById('copySummaryBtnText');
    if (copyBtnText) {
      const orig = copyBtnText.textContent;
      copyBtnText.textContent = 'คัดลอกแล้ว! ✓';
      setTimeout(() => { copyBtnText.textContent = orig; }, 2000);
    }
  } catch (err) {
    alert('ไม่สามารถคัดลอกได้อัตโนมัติ: ' + err.message);
  }
}

// Hook up Summary UI Buttons
const summaryBtn = document.getElementById('summaryBtn');
const closeSummaryBtn = document.getElementById('closeSummaryBtn');
const doneSummaryBtn = document.getElementById('doneSummaryBtn');
const downloadDocBtn = document.getElementById('downloadDocBtn');
const downloadMdBtn = document.getElementById('downloadMdBtn');
const printSummaryBtn = document.getElementById('printSummaryBtn');
const copySummaryBtn = document.getElementById('copySummaryBtn');

if (summaryBtn) {
  summaryBtn.addEventListener('click', () => {
    if (!requireProFeature('สรุปการประชุมและแผนงาน AI')) return;
    generateAndShowMeetingSummary(false);
  });
}
if (closeSummaryBtn) {
  closeSummaryBtn.addEventListener('click', () => {
    document.getElementById('summaryModal').classList.remove('show');
  });
}
if (doneSummaryBtn) {
  doneSummaryBtn.addEventListener('click', () => {
    document.getElementById('summaryModal').classList.remove('show');
  });
}
if (downloadDocBtn) downloadDocBtn.addEventListener('click', downloadWordDoc);
if (downloadMdBtn) downloadMdBtn.addEventListener('click', downloadMarkdownFile);
if (printSummaryBtn) printSummaryBtn.addEventListener('click', printSummaryPdf);
if (copySummaryBtn) copySummaryBtn.addEventListener('click', copySummaryText);

// ==========================================
// SaaS Auth, PRO Unlock & Owner Admin Logic
// ==========================================
function isProUser() {
  return Boolean(state.user && (state.user.role === 'owner' || state.user.plan === 'pro'));
}

function requireProFeature(featureName) {
  if (isProUser()) return true;
  if (!state.user) {
    openAuthModal('login');
    const loginErr = document.getElementById('loginError');
    if (loginErr) loginErr.textContent = `กรุณาเข้าสู่ระบบหรือสมัคร PRO เพื่อใช้งาน "${featureName}"`;
    return false;
  }
  openProModal();
  return false;
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (state.authToken) {
    headers['Authorization'] = `Bearer ${state.authToken}`;
  }
  return headers;
}

function updateUserUI() {
  const planBadge = document.getElementById('planBadge');
  const upgradeProBtn = document.getElementById('upgradeProBtn');
  const ownerAdminBtn = document.getElementById('ownerAdminBtn');
  const accountAvatar = document.getElementById('accountAvatar');
  const accountName = document.getElementById('accountName');

  const loggedOutView = document.getElementById('authLoggedOutView');
  const loggedInView = document.getElementById('authLoggedInView');

  if (!state.user) {
    if (planBadge) {
      planBadge.textContent = 'FREE';
      planBadge.className = 'badge-plan badge-free-tier';
    }
    if (upgradeProBtn) upgradeProBtn.style.display = 'inline-flex';
    if (ownerAdminBtn) ownerAdminBtn.style.display = 'none';
    if (accountAvatar) accountAvatar.textContent = '👤';
    if (accountName) accountName.textContent = 'เข้าสู่ระบบ';
    if (loggedOutView) loggedOutView.style.display = 'block';
    if (loggedInView) loggedInView.style.display = 'none';
    return;
  }

  const isOwner = state.user.role === 'owner';
  const isPro = isProUser();

  if (planBadge) {
    if (isOwner) {
      planBadge.textContent = 'OWNER';
      planBadge.className = 'badge-plan badge-owner-tier';
    } else if (isPro) {
      planBadge.textContent = 'PRO';
      planBadge.className = 'badge-plan badge-pro-tier';
    } else {
      planBadge.textContent = 'FREE';
      planBadge.className = 'badge-plan badge-free-tier';
    }
  }

  if (upgradeProBtn) upgradeProBtn.style.display = isPro ? 'none' : 'inline-flex';
  if (ownerAdminBtn) ownerAdminBtn.style.display = isOwner ? 'inline-flex' : 'none';
  if (accountAvatar) accountAvatar.textContent = (state.user.name || 'U').charAt(0).toUpperCase();
  if (accountName) accountName.textContent = state.user.name || state.user.email;

  if (loggedOutView) loggedOutView.style.display = 'none';
  if (loggedInView) loggedInView.style.display = 'block';

  const profileAvatarLg = document.getElementById('profileAvatarLg');
  const profileName = document.getElementById('profileName');
  const profileEmail = document.getElementById('profileEmail');
  const profilePlanBadge = document.getElementById('profilePlanBadge');
  const profileExpiry = document.getElementById('profileExpiry');
  const profileTransCount = document.getElementById('profileTransCount');
  const profileRoleLabel = document.getElementById('profileRoleLabel');
  const profileUpgradeBtn = document.getElementById('profileUpgradeBtn');
  const profileOwnerBtn = document.getElementById('profileOwnerBtn');

  if (profileAvatarLg) profileAvatarLg.textContent = (state.user.name || 'U').charAt(0).toUpperCase();
  if (profileName) profileName.textContent = state.user.name;
  if (profileEmail) profileEmail.textContent = state.user.email;
  if (profileTransCount) profileTransCount.textContent = state.user.translationsCount || 0;
  if (profileRoleLabel) profileRoleLabel.textContent = isOwner ? 'Owner (เจ้าของระบบ)' : (isPro ? 'PRO Member' : 'Free Member');

  if (profilePlanBadge) {
    profilePlanBadge.textContent = isOwner ? 'OWNER' : (isPro ? 'PRO' : 'FREE');
    profilePlanBadge.className = `badge-plan ${isOwner ? 'badge-owner-tier' : (isPro ? 'badge-pro-tier' : 'badge-free-tier')}`;
  }
  if (profileExpiry) {
    if (state.user.proExpiresAt === 'lifetime') {
      profileExpiry.textContent = 'ใช้งานได้ตลอดชีพ (Lifetime)';
    } else if (state.user.proExpiresAt && isPro) {
      profileExpiry.textContent = 'หมดอายุ: ' + new Date(state.user.proExpiresAt).toLocaleDateString('th-TH');
    } else {
      profileExpiry.textContent = '';
    }
  }
  if (profileUpgradeBtn) profileUpgradeBtn.style.display = isPro ? 'none' : 'block';
  if (profileOwnerBtn) profileOwnerBtn.style.display = isOwner ? 'block' : 'none';
}

async function fetchCurrentUser() {
  try {
    const res = await fetch('/api/auth/me', { headers: authHeaders() });
    if (res.ok) {
      const data = await res.json();
      state.user = data.authenticated ? data.user : null;
      if (!state.user) {
        state.authToken = '';
        localStorage.removeItem('dt_auth_token');
      }
      updateUserUI();
    }
  } catch (e) {
    console.warn('Auth check skipped:', e);
  }
}

function openAuthModal(defaultTab = 'login') {
  const modal = document.getElementById('authModal');
  if (!modal) return;
  modal.classList.add('show');
  if (!state.user) {
    switchAuthTab(defaultTab);
  }
}

function switchAuthTab(tab) {
  const tabLoginBtn = document.getElementById('tabLoginBtn');
  const tabRegisterBtn = document.getElementById('tabRegisterBtn');
  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');
  const loginErr = document.getElementById('loginError');
  const regErr = document.getElementById('registerError');
  if (loginErr) loginErr.textContent = '';
  if (regErr) regErr.textContent = '';

  if (tab === 'register') {
    tabLoginBtn?.classList.remove('active');
    tabRegisterBtn?.classList.add('active');
    if (loginForm) loginForm.style.display = 'none';
    if (registerForm) registerForm.style.display = 'flex';
  } else {
    tabRegisterBtn?.classList.remove('active');
    tabLoginBtn?.classList.add('active');
    if (registerForm) registerForm.style.display = 'none';
    if (loginForm) loginForm.style.display = 'flex';
  }
}

function openProModal() {
  const proModal = document.getElementById('proModal');
  const redeemError = document.getElementById('redeemError');
  if (redeemError) redeemError.textContent = '';
  if (proModal) proModal.classList.add('show');
}

async function openAdminModal() {
  const adminModal = document.getElementById('adminModal');
  if (!adminModal) return;
  adminModal.classList.add('show');
  await loadAdminOverview();
}

async function loadAdminOverview() {
  try {
    const res = await fetch('/api/admin/overview', { headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'โหลดข้อมูลไม่สำเร็จ');

    document.getElementById('adminTotalUsers').textContent = data.stats.totalUsers;
    document.getElementById('adminProUsers').textContent = data.stats.proUsers;
    document.getElementById('adminUnusedKeys').textContent = data.stats.unusedKeys;
    document.getElementById('adminTotalTrans').textContent = data.stats.totalTranslations;

    const usersBody = document.getElementById('adminUsersBody');
    if (usersBody) {
      usersBody.innerHTML = data.users.map(u => {
        const isOwner = u.role === 'owner';
        const badge = isOwner
          ? '<span class="badge-plan badge-owner-tier">OWNER</span>'
          : (u.plan === 'pro' ? '<span class="badge-plan badge-pro-tier">PRO</span>' : '<span class="badge-plan badge-free-tier">FREE</span>');
        const actionBtn = isOwner
          ? '<span style="color:#a78bfa;font-size:11px;">เจ้าของระบบ</span>'
          : (u.plan === 'pro'
            ? `<button class="btn-mini" onclick="adminSetUserPlan(${u.id}, 'free')">ปรับเป็น Free</button>`
            : `<button class="btn-mini" style="background:#f59e0b;color:#000;border:none;font-weight:700;" onclick="adminSetUserPlan(${u.id}, 'pro')">อัปเกรด PRO</button>`);
        return `
          <tr>
            <td>${escapeHtml(u.name)}</td>
            <td>${escapeHtml(u.email)}</td>
            <td>${badge}</td>
            <td>${u.translationsCount || 0}</td>
            <td>${actionBtn}</td>
          </tr>
        `;
      }).join('');
    }

    const keysBody = document.getElementById('adminKeysBody');
    if (keysBody) {
      keysBody.innerHTML = data.keys.map(k => {
        const durLabel = k.duration_days === 0 ? 'ตลอดชีพ' : `${k.duration_days} วัน`;
        const statusHtml = k.is_used
          ? '<span style="color:#f87171;">ใช้แล้ว</span>'
          : '<span style="color:#34d399;font-weight:600;">พร้อมใช้งาน</span>';
        return `
          <tr>
            <td style="font-family:monospace;font-weight:600;">${escapeHtml(k.code)}</td>
            <td>${durLabel}</td>
            <td>${statusHtml}</td>
            <td>${k.used_by_email ? escapeHtml(k.used_by_email) : '-'}</td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    alert('ไม่สามารถโหลด Owner Console: ' + err.message);
  }
}

window.adminSetUserPlan = async function(userId, plan) {
  try {
    const res = await fetch('/api/admin/users/plan', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ userId, plan, durationDays: 30 })
    });
    if (res.ok) {
      await loadAdminOverview();
    }
  } catch (e) {
    alert('เกิดข้อผิดพลาด: ' + e.message);
  }
};

// Wire Auth / PRO / Admin DOM Events
document.getElementById('accountBtn')?.addEventListener('click', () => openAuthModal('login'));
document.getElementById('closeAuthBtn')?.addEventListener('click', () => document.getElementById('authModal')?.classList.remove('show'));
document.getElementById('tabLoginBtn')?.addEventListener('click', () => switchAuthTab('login'));
document.getElementById('tabRegisterBtn')?.addEventListener('click', () => switchAuthTab('register'));

document.getElementById('quickOwnerFillBtn')?.addEventListener('click', () => {
  document.getElementById('loginEmail').value = 'owner@digitaltranslate.com';
  document.getElementById('loginPassword').value = 'Owner@2026';
});

document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('loginEmail').value;
  const password = document.getElementById('loginPassword').value;
  const errEl = document.getElementById('loginError');
  errEl.textContent = '';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'เข้าสู่ระบบไม่สำเร็จ');

    state.authToken = data.token;
    state.user = data.user;
    localStorage.setItem('dt_auth_token', data.token);
    updateUserUI();
    document.getElementById('authModal').classList.remove('show');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

document.getElementById('registerForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('regName').value;
  const email = document.getElementById('regEmail').value;
  const password = document.getElementById('regPassword').value;
  const errEl = document.getElementById('registerError');
  errEl.textContent = '';

  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'สมัครสมาชิกไม่สำเร็จ');

    state.authToken = data.token;
    state.user = data.user;
    localStorage.setItem('dt_auth_token', data.token);
    updateUserUI();
    document.getElementById('authModal').classList.remove('show');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

document.getElementById('logoutBtn')?.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST', headers: authHeaders() }).catch(() => {});
  state.authToken = '';
  state.user = null;
  localStorage.removeItem('dt_auth_token');
  updateUserUI();
  document.getElementById('authModal').classList.remove('show');
});

document.getElementById('upgradeProBtn')?.addEventListener('click', openProModal);
document.getElementById('profileUpgradeBtn')?.addEventListener('click', () => {
  document.getElementById('authModal').classList.remove('show');
  openProModal();
});
document.getElementById('closeProBtn')?.addEventListener('click', () => document.getElementById('proModal')?.classList.remove('show'));

document.getElementById('ownerAdminBtn')?.addEventListener('click', openAdminModal);
document.getElementById('profileOwnerBtn')?.addEventListener('click', () => {
  document.getElementById('authModal').classList.remove('show');
  openAdminModal();
});
document.getElementById('closeAdminBtn')?.addEventListener('click', () => document.getElementById('adminModal')?.classList.remove('show'));
document.getElementById('refreshAdminBtn')?.addEventListener('click', loadAdminOverview);

document.querySelectorAll('.btn-tier').forEach(btn => {
  btn.addEventListener('click', async () => {
    if (!state.user) {
      document.getElementById('proModal').classList.remove('show');
      openAuthModal('login');
      document.getElementById('loginError').textContent = 'กรุณาเข้าสู่ระบบก่อนสมัครแพ็กเกจ PRO';
      return;
    }
    const pkg = btn.dataset.package;
    const res = await fetch('/api/pro/checkout', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ packageType: pkg })
    });
    const data = await res.json();
    if (res.ok && data.user) {
      state.user = data.user;
      updateUserUI();
      document.getElementById('proModal').classList.remove('show');
      alert('🎉 อัปเกรดเป็น Digital Translate PRO สำเร็จ! ปลดล็อคฟีเจอร์ AI ทั้งหมดเรียบร้อยแล้วครับ');
    } else {
      alert(data.error || 'ไม่สามารถอัปเกรดได้');
    }
  });
});

document.getElementById('redeemKeyBtn')?.addEventListener('click', async () => {
  const errEl = document.getElementById('redeemError');
  errEl.textContent = '';
  if (!state.user) {
    document.getElementById('proModal').classList.remove('show');
    openAuthModal('login');
    document.getElementById('loginError').textContent = 'กรุณาเข้าสู่ระบบก่อนใส่ License Key';
    return;
  }
  const code = document.getElementById('redeemKeyInput').value;
  try {
    const res = await fetch('/api/pro/redeem', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ code })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'รหัส Key ไม่ถูกต้อง');
    state.user = data.user;
    updateUserUI();
    document.getElementById('redeemKeyInput').value = '';
    document.getElementById('proModal').classList.remove('show');
    alert('🎉 เปิดใช้งาน Digital Translate PRO ด้วย License Key สำเร็จ!');
  } catch (err) {
    errEl.textContent = err.message;
  }
});

document.getElementById('generateKeysBtn')?.addEventListener('click', async () => {
  const count = document.getElementById('keyGenCount').value;
  const durationDays = document.getElementById('keyGenDuration').value;
  try {
    const res = await fetch('/api/admin/keys/generate', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ count: Number(count), durationDays: Number(durationDays) })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'สร้าง Key ไม่สำเร็จ');
    const box = document.getElementById('newlyGeneratedKeys');
    box.style.display = 'block';
    box.innerHTML = '<strong>✅ สร้าง License Key สำเร็จ (ส่งให้ลูกค้าได้เลย):</strong><br>' + data.keys.map(k => k.code).join('<br>');
    await loadAdminOverview();
  } catch (err) {
    alert(err.message);
  }
});

// Initial Setup
updateHeaderLabels();
updateTtsButtons();
resetVisualizer();
fetchCurrentUser();
