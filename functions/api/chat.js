// Cloudflare Pages Function: /api/chat
// 3-Way Live Dispatch Chat: Client (Web) <-> Worker (Cloudflare Workers AI) <-> Owner (Telegram)

const GROUP_CHAT_ID = '-1004418238851'; // Intake_Supergroup_DondlingerGC
const PERSONAL_CHAT_ID = '8104595144'; // Owner personal Telegram
const OWNER_TAKEOVER_WINDOW_MS = 10 * 60 * 1000; // 10 minutes: AI yields once owner joins live

const AI_MODELS = [
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
];

function extractAiText(res) {
  if (!res) return '';
  if (typeof res === 'string') return res.trim();
  if (typeof res.response === 'string' && res.response.trim()) {
    return res.response.trim();
  }
  const msg = res.choices && res.choices[0] && res.choices[0].message;
  if (msg) {
    if (typeof msg.content === 'string' && msg.content.trim()) {
      return msg.content.trim();
    }
    if (Array.isArray(msg.content)) {
      const joined = msg.content
        .map(p => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')))
        .join('')
        .trim();
      if (joined) return joined;
    }
  }
  if (res.result && typeof res.result.response === 'string' && res.result.response.trim()) {
    return res.result.response.trim();
  }
  return '';
}

// In-memory fallback if D1 table is initializing or temporarily unavailable
const MEMORY_SESSIONS = new Map();
let chatDbInitialized = false;

async function initChatDb(db) {
  if (!db || chatDbInitialized) return;
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS dgc_chat_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        sender_role TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`
      CREATE INDEX IF NOT EXISTS idx_dgc_chat_session ON dgc_chat_messages(session_id, created_at)
    `).run();
    chatDbInitialized = true;
  } catch (err) {
    console.warn('initChatDb notice:', err.message);
  }
}

async function saveMessage(db, msg) {
  if (db) {
    try {
      await db.prepare(`
        INSERT INTO dgc_chat_messages (id, session_id, sender_role, sender_name, message, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(msg.id, msg.session_id, msg.sender_role, msg.sender_name, msg.message, msg.created_at).run();
      return;
    } catch (e) {
      console.warn('DB write error, using memory fallback:', e.message);
    }
  }

  // Fallback to in-memory store
  if (!MEMORY_SESSIONS.has(msg.session_id)) {
    MEMORY_SESSIONS.set(msg.session_id, []);
  }
  const arr = MEMORY_SESSIONS.get(msg.session_id);
  arr.push(msg);
  if (arr.length > 50) arr.shift();
}

async function getMessages(db, sessionId, afterTimestamp = 0) {
  if (db) {
    try {
      const res = await db.prepare(`
        SELECT id, session_id, sender_role, sender_name, message, created_at
        FROM dgc_chat_messages
        WHERE session_id = ? AND created_at > ?
        ORDER BY created_at ASC
      `).bind(sessionId, afterTimestamp).all();
      if (res && res.results) {
        return res.results;
      }
    } catch (e) {
      console.warn('DB read error, using memory fallback:', e.message);
    }
  }

  const arr = MEMORY_SESSIONS.get(sessionId) || [];
  return arr.filter(m => m.created_at > afterTimestamp);
}

async function sendTelegramAlert(token, text, targets = [PERSONAL_CHAT_ID, GROUP_CHAT_ID], options = {}) {
  if (!token) {
    console.warn('Telegram alert skipped: TELEGRAM_BOT_TOKEN not configured');
    return;
  }
  const promises = targets.map(async chatId => {
    try {
      const payload = {
        chat_id: chatId,
        text: text,
        parse_mode: 'HTML'
      };
      if (options.replyMarkup) payload.reply_markup = options.replyMarkup;
      if (options.disableNotification) payload.disable_notification = true;

      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      console.warn(`Telegram dispatch to ${chatId} failed:`, err.message);
    }
  });

  await Promise.allSettled(promises);
}

function isOwnerActiveInSession(messages, nowMs = Date.now()) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender_role === 'owner') {
      const ts = Number(m.created_at || 0);
      return (nowMs - ts) <= OWNER_TAKEOVER_WINDOW_MS;
    }
  }
  return false;
}

function hasContactInfo(contactInfo, messages) {
  const phoneOrEmail = /(\d{3}[\s.\-)]*\d{3}[\s.\-]*\d{4}|[^\s@]+@[^\s@]+\.[^\s@]+)/;
  if (contactInfo && contactInfo.trim().length >= 5) return true;
  if (!Array.isArray(messages)) return false;
  return messages.some(m => m.sender_role === 'client' && phoneOrEmail.test(m.message || ''));
}

export async function onRequest(context) {
  const { request, env } = context;
  const token = env.TELEGRAM_BOT_TOKEN || '';
  const db = env.DB || null;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      }
    });
  }

  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*'
  };

  await initChatDb(db);

  // 1. GET: Poll messages for a session
  if (request.method === 'GET') {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get('sessionId');
    const after = parseInt(url.searchParams.get('after') || '0', 10);

    if (!sessionId) {
      return new Response(JSON.stringify({ error: 'sessionId required' }), { status: 400, headers: corsHeaders });
    }

    const messages = await getMessages(db, sessionId, after);
    const fullHistory = after > 0 ? await getMessages(db, sessionId, 0) : messages;
    const ownerActive = isOwnerActiveInSession(fullHistory);
    return new Response(JSON.stringify({ sessionId, ownerActive, messages }), { headers: corsHeaders });
  }

  // 2. POST: New message from Client
  if (request.method === 'POST') {
    try {
      const body = await request.json();
      const sessionId = body.sessionId || ('client_' + Math.random().toString(36).substring(2, 9));
      const clientName = (body.name || 'Website Visitor').trim() || 'Website Visitor';
      const contactInfo = (body.contact || '').trim();
      const text = (body.message || '').trim();

      if (!text) {
        return new Response(JSON.stringify({ error: 'Message cannot be empty' }), { status: 400, headers: corsHeaders });
      }

      // Inspect prior session history BEFORE saving so we know if owner took over & have conversation context
      const priorMessages = await getMessages(db, sessionId, 0);
      const nowMs = Date.now();
      const ownerActive = isOwnerActiveInSession(priorMessages, nowMs);

      const clientMsg = {
        id: 'msg_' + nowMs + '_' + Math.random().toString(36).substring(2, 6),
        session_id: sessionId,
        sender_role: 'client',
        sender_name: clientName,
        message: text,
        created_at: nowMs
      };
      await saveMessage(db, clientMsg);

      // Single crisp Telegram alert per real client message (never echo AI replies to personal phone)
      const headerLine = ownerActive
        ? `💬 <b>LIVE CLIENT REPLY (You're Live)</b>`
        : `💬 <b>LIVE 3-WAY CHAT INQUIRY</b>`;
      const contactLine = contactInfo
        ? `📱 <b>Contact:</b> <code>${escapeHtml(contactInfo)}</code>\n`
        : `📱 <b>Contact:</b> <i>Not provided yet</i>\n`;
      const tgText = `${headerLine}\n` +
        `<code>[SID:${sessionId}]</code>\n` +
        `👤 <b>Client:</b> ${escapeHtml(clientName)}\n` +
        contactLine +
        `📝 <b>Message:</b> "${escapeHtml(text)}"\n\n` +
        `👉 <i>Reply directly to this Telegram message to respond live as Dondlinger General Contracting.</i>`;

      await sendTelegramAlert(token, tgText, [PERSONAL_CHAT_ID, GROUP_CHAT_ID]);

      // Owner-Takeover Mutex: once owner has replied in the last 10 min, AI stays silent completely
      let usedModel = null;
      let lastAiError = null;
      if (!ownerActive) {
        const recentHistory = priorMessages.slice(-10);
        const contactOnFile = hasContactInfo(contactInfo, [...priorMessages, clientMsg]);

        let workerReplyText = '';
        if (env.AI) {
          const systemPrompt = `You are a knowledgeable, straight-talking estimating assistant for Dondlinger General Contracting LLC, based in Wisconsin Rapids, WI.

SERVICE AREA:
- Serving Central Wisconsin (~45-mile radius): Wisconsin Rapids, Stevens Point, Plover, Marshfield, Nekoosa, Port Edwards, Biron, Rudolph, Rome, and Wood, Portage, Marathon, and Adams Counties.
- If a visitor asks from outside Central Wisconsin (for example Miami, another state, or hours away), clearly and politely tell them we are based in Wisconsin Rapids and only work in Central Wisconsin, so they are outside our service area.

TRADES, SPECS & ROUGH BALLPARKS (always frame pricing as rough ballparks; final written pricing follows a quick site walk):
- Concrete Flatwork (patios, walkways, driveways, stoops, slabs): 4,000 PSI air-entrained concrete, compacted road-base, epoxied dowels, hand-tooled control joints (zero saw cuts) — rough ballpark $11–$17/sq ft.
- Decks & Stairs: Pressure-treated or composite (Trex/TimberTech) on 48-inch frost-line footings per WI SPS 321 — rough ballpark $45–$85/sq ft.
- Structural Framing & Additions: Load-bearing wall removals, LVL beams, garages, two-story additions.
- Drywall & Ceilings: Hanging, taping, GA-214 Level 4/5 skim-coat finishing, commercial suspended drop ceilings, and insulated Pro-Rib steel garage ceilings (rough ballpark $3,200–$6,200).
- Siding, Exterior Trim & Remodels: LP SmartSide, vinyl/steel siding, on-site aluminum brake-metal trim, replacement windows/doors, kitchens, bathrooms, and basements.

CONVERSATION RULES:
- Actually answer the visitor's specific question directly in 2–3 natural, helpful sentences — talk like a real contractor/estimator, never robotic or canned.
- NEVER repeat "Welcome" or "our lead estimator has been paged live" on every reply.
- Do NOT nag for a phone number on simple factual or out-of-area questions.
- ${contactOnFile ? `Client contact is already on file (${contactInfo || 'in chat'}) — do NOT ask for their phone or email again.` : 'Only invite them to leave their cell/email or call/text (715) 459-3050 when they are in Central Wisconsin and ready for an exact written estimate or site walk.'}
- Keep company identity strictly "Dondlinger General Contracting LLC" and NEVER use any personal first name.`;

          const aiMessages = [{ role: 'system', content: systemPrompt }];
          for (const m of recentHistory) {
            aiMessages.push({
              role: m.sender_role === 'client' ? 'user' : 'assistant',
              content: m.message
            });
          }
          const userTurn = contactInfo
            ? `[Contact on file: ${contactInfo}] ${text}`
            : text;
          aiMessages.push({ role: 'user', content: userTurn });

          for (const model of AI_MODELS) {
            try {
              const aiResponse = await env.AI.run(model, {
                messages: aiMessages,
                max_tokens: 220,
                temperature: 0.4
              });
              const extracted = extractAiText(aiResponse);
              if (extracted) {
                workerReplyText = extracted;
                usedModel = model;
                lastAiError = null;
                break;
              }
              lastAiError = `Empty response from ${model}: ${JSON.stringify(aiResponse).slice(0, 200)}`;
            } catch (aiErr) {
              lastAiError = `${model}: ${aiErr && aiErr.message ? aiErr.message : String(aiErr)}`;
              console.warn('Workers AI model error:', lastAiError);
            }
          }
        } else {
          lastAiError = 'env.AI binding missing';
        }

        if (!workerReplyText) {
          workerReplyText = contactOnFile
            ? `Got it—our estimating team has your note and contact info. What town in Central Wisconsin is the project in, and roughly how big is the space?`
            : `We're based in Wisconsin Rapids serving Central Wisconsin (concrete, decks, framing, drywall, steel ceilings, siding, and remodels). What town is your project in, and what are you looking to get done?`;
        }

        const workerMsg = {
          id: 'msg_' + (Date.now() + 1) + '_' + Math.random().toString(36).substring(2, 6),
          session_id: sessionId,
          sender_role: 'worker',
          sender_name: 'DGC Dispatch',
          message: workerReplyText,
          created_at: Date.now() + 1
        };
        await saveMessage(db, workerMsg);

        // Silent log to intake supergroup ONLY (zero personal phone buzz for bot echoes)
        const tgWorkerLog = `👷 <b>DGC Dispatch${usedModel ? ` (${escapeHtml(usedModel)})` : ' (fallback)'}:</b>\n` +
          `<code>[SID:${sessionId}]</code>\n` +
          `"${escapeHtml(workerReplyText)}"`;
        await sendTelegramAlert(token, tgWorkerLog, [GROUP_CHAT_ID], { disableNotification: true });
      }

      const allMessages = await getMessages(db, sessionId, 0);
      const payload = {
        sessionId,
        ownerActive,
        messages: allMessages,
        aiUsed: Boolean(usedModel),
        aiModel: usedModel || null
      };
      if (!usedModel && lastAiError) {
        payload.aiError = lastAiError;
      }
      return new Response(JSON.stringify(payload), { headers: corsHeaders });
    } catch (err) {
      console.error('Chat POST error:', err);
      return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
    }
  }

  return new Response('Method not allowed', { status: 405, headers: corsHeaders });
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
