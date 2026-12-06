// Cloudflare Pages Function: /api/intake
// Universal Polymorphic Telegram Lead, Photo & Voice Audio Dispatch Pipeline for Dondlinger General Contracting

async function sendAudioToTelegram(token, chatId, audioFile, caption, threadId = null) {
  try {
    const ab = await audioFile.arrayBuffer();
    const mime = audioFile.type || 'audio/webm';
    const blob = new Blob([ab], { type: mime });
    const name = audioFile.name || 'voice_intake.webm';

    // 1. Primary attempt: sendVoice (rendered as native inline voice message in Telegram)
    try {
      const fd = new FormData();
      fd.append('chat_id', chatId);
      if (threadId) fd.append('message_thread_id', threadId);
      if (caption) fd.append('caption', caption.length > 1024 ? caption.substring(0, 1020) + '...' : caption);
      fd.append('parse_mode', 'Markdown');
      fd.append('voice', blob, name);
      const res = await fetch(`https://api.telegram.org/bot${token}/sendVoice`, { method: 'POST', body: fd });
      const json = await res.json();
      if (json.ok) return { ok: true, res: json };
    } catch (e) {
      console.warn('Telegram sendVoice attempt failed:', e);
    }

    // 2. Secondary attempt: sendAudio (rendered as playable audio track)
    try {
      const fd = new FormData();
      fd.append('chat_id', chatId);
      if (threadId) fd.append('message_thread_id', threadId);
      if (caption) fd.append('caption', caption.length > 1024 ? caption.substring(0, 1020) + '...' : caption);
      fd.append('parse_mode', 'Markdown');
      fd.append('audio', blob, name);
      const res = await fetch(`https://api.telegram.org/bot${token}/sendAudio`, { method: 'POST', body: fd });
      const json = await res.json();
      if (json.ok) return { ok: true, res: json };
    } catch (e) {
      console.warn('Telegram sendAudio attempt failed:', e);
    }

    // 3. Fallback attempt: sendDocument (guaranteed binary file delivery)
    const fd = new FormData();
    fd.append('chat_id', chatId);
    if (threadId) fd.append('message_thread_id', threadId);
    if (caption) fd.append('caption', caption.length > 1024 ? caption.substring(0, 1020) + '...' : caption);
    fd.append('parse_mode', 'Markdown');
    fd.append('document', blob, name);
    const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: fd });
    const json = await res.json();
    return { ok: json.ok, res: json };
  } catch (err) {
    console.error('Audio dispatch error:', err);
    return { ok: false, error: err.message };
  }
}

const ALLOWED_ORIGINS = new Set([
  'https://dondlingergc.com',
  'https://www.dondlingergc.com',
  'https://dondlingergc-github-io.pages.dev',
  'https://voice-intake-app.dondlingergc.com'
]);

const BOT_UA_RE = /(HeadlessChrome|PhantomJS|Selenium|Playwright|Puppeteer|python-requests|Go-http-client|scrapy|wget|curl\/)/i;
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/;

function buildCorsHeaders(request) {
  const reqOrigin = request?.headers?.get('origin') || '';
  const allowOrigin = ALLOWED_ORIGINS.has(reqOrigin) ? reqOrigin : 'https://dondlingergc.com';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Vary': 'Origin'
  };
}

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: cors
    });
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ status: 'ready', service: 'dgc-dispatch-gateway' }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ...cors
      }
    });
  }

  // Bot & headless browser gate (blocks HeadlessChrome cold-outreach spam before D1/Telegram)
  const reqUa = request.headers.get('user-agent') || '';
  if (!reqUa || BOT_UA_RE.test(reqUa)) {
    return new Response(JSON.stringify({ success: false, error: 'Automated submissions rejected.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', ...cors }
    });
  }

  // Retrieve Telegram bot token & chat IDs strictly from environment secrets
  const BOT_TOKEN = env.TELEGRAM_BOT_TOKEN || '';
  const GROUP_CHAT_ID = env.TELEGRAM_GROUP_CHAT_ID || '-1004418238851'; // Intake_Supergroup_DondlingerGC
  const PERSONAL_CHAT_ID = env.TELEGRAM_CHAT_ID || '8104595144';

  const contentType = request.headers.get('content-type') || '';
  let leadName = 'General Inquiry';
  let contact = 'Not provided';
  let service = 'General Scope';
  let city = 'Central Wisconsin';
  let notes = 'No additional notes';
  let origin = 'dondlingergc.com';
  let leadType = 'client';
  let honeypotVal = '';
  let photos = [];
  let voiceAudio = null;
  const cookieHeader = request.headers.get('cookie') || '';
  const sidCookieMatch = cookieHeader.match(/(?:^|;\s*)dgc_sid=([^;]+)/);
  let formSid = sidCookieMatch ? decodeURIComponent(sidCookieMatch[1]) : '';

  try {
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      honeypotVal = String(formData.get('website') || formData.get('company_url') || formData.get('_gotcha') || formData.get('hp_field') || '').trim();
      leadName = formData.get('name') || leadName;
      contact = formData.get('contact') || formData.get('phone') || formData.get('email') || contact;
      service = formData.get('service') || formData.get('trade') || service;
      city = formData.get('city') || formData.get('address') || city;
      notes = formData.get('notes') || formData.get('description') || notes;
      origin = formData.get('origin') || origin;
      formSid = formData.get('sid') || formSid;
      leadType = formData.get('lead_type') || (origin.toLowerCase().includes('contractor') ? 'contractor' : 'client');

      // Extract photos AND voice audio files across Cloudflare Workers runtime
      for (const [key, value] of formData.entries()) {
        const lowerKey = key.toLowerCase();
        const isVoiceKey = lowerKey.includes('voice') || lowerKey.includes('audio') || lowerKey.includes('recording') || lowerKey.includes('speech');
        const isPhotoKey = lowerKey.includes('photo') || lowerKey.includes('image') || lowerKey.includes('file');
        const hasBinaryPayload = value && typeof value === 'object' && (
          (typeof File !== 'undefined' && value instanceof File) ||
          (typeof Blob !== 'undefined' && value instanceof Blob) ||
          (typeof value.arrayBuffer === 'function' && typeof value.size === 'number' && value.size > 0)
        );

        if (hasBinaryPayload && value.size > 0) {
          if (isVoiceKey || (value.type && value.type.startsWith('audio/'))) {
            voiceAudio = value;
          } else {
            photos.push(value);
          }
        } else if (isVoiceKey && value && typeof value.arrayBuffer === 'function' && value.size > 0) {
          voiceAudio = value;
        } else if (isPhotoKey && value && typeof value.arrayBuffer === 'function' && value.size > 0) {
          photos.push(value);
        }
      }
    } else if (contentType.includes('application/json')) {
      const json = await request.json();
      honeypotVal = String(json.website || json.company_url || json._gotcha || json.hp_field || '').trim();

      // Handle nested VoiceIntake PWA payload ({ clientInfo, projectScope, timeline, keyRequirements, actionItems })
      if (json.clientInfo) {
        leadName = json.clientInfo.name || leadName;
        const contactParts = [json.clientInfo.phone, json.clientInfo.email, json.clientInfo.company].filter(Boolean);
        contact = contactParts.length > 0 ? contactParts.join(' • ') : contact;
      } else {
        leadName = json.name || leadName;
        contact = json.contact || json.phone || json.email || contact;
      }

      service = json.service || json.projectScope || (json.keyRequirements ? json.keyRequirements.join(', ') : service);
      city = json.city || json.address || (json.timeline ? `Timeline: ${json.timeline}` : city);
      origin = json.source || json.origin || 'voice-intake-app.dondlingergc.com';
      leadType = json.lead_type || json.leadType || (origin.toLowerCase().includes('contractor') ? 'contractor' : 'client');

      // Build rich Markdown notes if structured payload
      if (json.projectScope || json.keyRequirements) {
        const sections = [];
        if (json.estimatedBudget) sections.push(`💰 *Budget:* ${json.estimatedBudget}`);
        if (json.timeline) sections.push(`⏱️ *Timeline:* ${json.timeline}`);
        if (json.projectScope) sections.push(`📋 *Scope:* ${json.projectScope}`);
        if (json.keyRequirements && json.keyRequirements.length > 0) {
          sections.push(`📌 *Requirements:*\n• ${json.keyRequirements.join('\n• ')}`);
        }
        if (json.actionItems && json.actionItems.length > 0) {
          sections.push(`🎯 *Action Items:*\n• ${json.actionItems.join('\n• ')}`);
        }
        if (json.notes) sections.push(`📝 *Additional Notes:* ${json.notes}`);
        notes = sections.join('\n\n');
      } else {
        notes = json.notes || json.description || notes;
      }

      // Support base64 photos if passed in JSON
      if (Array.isArray(json.photos)) {
        for (const p of json.photos) {
          if (p.data && p.data.startsWith('data:image')) {
            const parts = p.data.split(',');
            const mime = parts[0].match(/:(.*?);/)[1];
            const byteString = atob(parts[1]);
            const ab = new ArrayBuffer(byteString.length);
            const ia = new Uint8Array(ab);
            for (let i = 0; i < byteString.length; i++) {
              ia[i] = byteString.charCodeAt(i);
            }
            const blob = new Blob([ab], { type: mime });
            photos.push(new File([blob], p.name || 'photo.jpg', { type: mime }));
          }
        }
      }

      // Support base64 voice audio if passed in JSON
      if (json.voice || json.audio) {
        const voiceData = json.voice || json.audio;
        if (typeof voiceData === 'string' && voiceData.includes(',')) {
          const parts = voiceData.split(',');
          const mime = parts[0].match(/:(.*?);/)?.[1] || 'audio/webm';
          const byteString = atob(parts[1]);
          const ab = new ArrayBuffer(byteString.length);
          const ia = new Uint8Array(ab);
          for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
          const blob = new Blob([ab], { type: mime });
          voiceAudio = new File([blob], json.voiceName || 'voice_memo.webm', { type: mime });
        }
      }
    } else {
      const text = await request.text();
      notes = text || notes;
    }

    if (honeypotVal) {
      return new Response(JSON.stringify({ success: true, dropped: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...cors }
      });
    }

    const isContractor = String(leadType || '').toLowerCase().includes('contractor') || String(leadType || '').toLowerCase().includes('b2b');
    const timestamp = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
    const nowIso = new Date().toISOString();
    const leadId = (isContractor ? 'B2B-' : 'DGC-') + Math.random().toString(36).substring(2, 8).toUpperCase();
    const tagLead = '#' + leadId.replace(/-/g, '_');
    const cleanDigits = (contact || '').replace(/[^0-9]/g, '');
    const cleanPhone = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;

    // Contact sanity gate: require valid phone (>=7 digits) or email unless binary photo/voice attached
    const hasValidContact = cleanDigits.length >= 7 || EMAIL_RE.test(String(contact || ''));
    if (!hasValidContact && photos.length === 0 && !voiceAudio) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Please provide a valid phone number or email address.'
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...cors }
      });
    }

    // 0. Persist Lead Immutably to Cloudflare D1 (Unified Traffic & Lead Lake)
    const trafficDb = env.TRAFFIC_DB || env.DB;
    let d1Logged = false;
    if (trafficDb) {
      const clientIp = request.headers.get('cf-connecting-ip') || 'Unknown';
      const cfCity = request.cf?.city || city || 'Central WI';
      const cfRegion = request.cf?.regionCode || request.cf?.region || 'WI';
      const ua = request.headers.get('user-agent') || '';
      const sid = formSid || ('lead_' + leadId);

      try {
        await trafficDb.prepare(`
          CREATE TABLE IF NOT EXISTS client_leads (
            lead_id TEXT PRIMARY KEY,
            lead_type TEXT,
            client_name TEXT,
            contact TEXT,
            clean_phone TEXT,
            city TEXT,
            service TEXT,
            notes TEXT,
            origin TEXT,
            photos_count INTEGER DEFAULT 0,
            has_voice INTEGER DEFAULT 0,
            ip TEXT,
            cf_city TEXT,
            cf_region TEXT,
            created_at TEXT
          )
        `).run();

        await trafficDb.prepare(`
          INSERT INTO client_leads (
            lead_id, lead_type, client_name, contact, clean_phone, city, service,
            notes, origin, photos_count, has_voice, ip, cf_city, cf_region, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          leadId, isContractor ? 'contractor_b2b' : 'client', leadName, contact, cleanPhone,
          city, String(service || ''), String(notes || ''), String(origin || 'dondlingergc.com'),
          photos.length, voiceAudio ? 1 : 0, clientIp, cfCity, cfRegion, nowIso
        ).run();

        await trafficDb.prepare(`
          INSERT INTO site_traffic_events (
            session_id, visitor_id, event_type, domain, page_path, page_title,
            details_json, ip, country, region, city, user_agent, created_at,
            trade_viewed, project_name, is_operator
          ) VALUES (?, ?, 'lead_intake', 'dondlingergc.com', ?, 'Lead Submission', ?, ?, 'US', ?, ?, ?, ?, ?, ?, 0)
        `).bind(
          sid, sid, String(origin || '/'),
          JSON.stringify({ lead_id: leadId, name: leadName, contact, service, notes, photos: photos.length, voice: !!voiceAudio }),
          clientIp, cfRegion, cfCity, ua, nowIso, String(service || 'General'), leadName
        ).run().catch(() => {});

        await trafficDb.prepare(`
          INSERT INTO site_sessions (
            session_id, visitor_id, domain, ip, country, region, city,
            user_agent, landing_page, identified_contact, first_seen, last_seen, duration_seconds, pageviews_count
          ) VALUES (?, ?, 'dondlingergc.com', ?, 'US', ?, ?, ?, ?, ?, ?, ?, 0, 1)
          ON CONFLICT(session_id) DO UPDATE SET
            last_seen = excluded.last_seen,
            identified_contact = COALESCE(excluded.identified_contact, site_sessions.identified_contact)
        `).bind(
          sid, sid, clientIp, cfRegion, cfCity, ua, String(origin || '/'),
          `${leadName} (${contact})`, nowIso, nowIso
        ).run().catch(() => {});

        d1Logged = true;
      } catch (d1Err) {
        console.error('D1 lead persistence notice:', d1Err);
      }
    }

    const telegramMessage = isContractor ? (
      `🏗️ *NEW CONTRACTOR B2B INTAKE (GVSM OUTSOURCE)* 📐\n\n` +
      `🏢 *Company / Contractor:* ${leadName}\n` +
      `📞 *Contact:* \`${contact}\`\n` +
      (cleanPhone ? `📲 *Quick Action:* \`tel://${cleanPhone}\` • \`sms://${cleanPhone}\`\n` : '') +
      `📍 *Jobsite / Location:* ${city}\n` +
      `🔨 *Requested Scope / Trade:* ${service}\n\n` +
      `📋 *Framing Specs & Project Notes:*\n${notes}\n\n` +
      `🎙️ *Voice Memo:* ${voiceAudio ? 'Attached below' : 'None'}\n` +
      `📸 *Blueprints / Site Photos:* ${photos.length > 0 ? photos.length + ' Attached' : 'None'}\n` +
      `🕒 *Timestamp:* ${timestamp}\n` +
      `🆔 *Ref ID:* \`${leadId}\`  ${tagLead} #CONTRACTOR_B2B\n` +
      `🌐 *Origin:* \`${origin}\``
    ) : (
      `🏡 *NEW CLIENT ESTIMATE REQUEST* ⚡\n` +
      `🏢 *Dondlinger General Contracting LLC*\n\n` +
      `👤 *Client:* ${leadName}\n` +
      `📞 *Contact:* \`${contact}\`\n` +
      (cleanPhone ? `📲 *Quick Action:* \`tel://${cleanPhone}\` • \`sms://${cleanPhone}\`\n` : '') +
      `📍 *Location:* ${city}\n` +
      `🔨 *Primary Trade:* ${typeof service === 'string' && service.length > 80 ? service.substring(0, 80) + '...' : service}\n\n` +
      `📝 *Scope & Requirements:*\n${notes}\n\n` +
      `🎙️ *Voice Memo:* ${voiceAudio ? 'Attached (Playable below)' : 'None'}\n` +
      `📸 *Site Photos:* ${photos.length > 0 ? photos.length + ' Attached' : 'None'}\n` +
      `🕒 *Timestamp:* ${timestamp}\n` +
      `🆔 *Ref ID:* \`${leadId}\`  ${tagLead} #CLIENT_LEAD\n` +
      `🌐 *Origin:* \`${origin}\``
    );

    let telegramSuccess = false;
    let telegramResponse = null;
    let threadId = null;

    const candidateTokens = [BOT_TOKEN].filter(Boolean);

    // Step 1: Attempt to spawn a dedicated Telegram Forum Topic Thread for this lead in the supergroup
    const cleanLead = (leadName && leadName !== 'General Inquiry' && leadName !== 'Hero Photo Quote')
      ? leadName
      : (contact && contact !== 'Not provided' ? contact : 'Direct Intake');
    const topicPrefix = isContractor ? '📐 [B2B CONTRACTOR]' : '🏡 [CLIENT ESTIMATE]';
    const topicTitle = `${topicPrefix} ${cleanLead} — Ref #${leadId}`;

    for (const token of candidateTokens) {
      try {
        const topicRes = await fetch(`https://api.telegram.org/bot${token}/createForumTopic`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: GROUP_CHAT_ID,
            name: topicTitle.substring(0, 128)
          })
        });
        const topicJson = await topicRes.json();
        if (topicJson.ok && topicJson.result && topicJson.result.message_thread_id) {
          threadId = topicJson.result.message_thread_id;
          break;
        }
      } catch (tErr) {
        console.warn('Telegram createForumTopic attempt failed:', tErr);
      }
    }

    const targetChatId = GROUP_CHAT_ID;

    // Step 2: Dispatch Attached Photos into the supergroup forum thread
    if (photos.length > 0) {
      for (const token of candidateTokens) {
        try {
          if (photos.length > 1) {
            // Atomic Photo Album via sendMediaGroup
            const mgFormData = new FormData();
            mgFormData.append('chat_id', targetChatId);
            if (threadId) mgFormData.append('message_thread_id', threadId);

            const mediaList = [];
            for (let i = 0; i < photos.length && i < 10; i++) {
              const pBuffer = await photos[i].arrayBuffer();
              const pBlob = new Blob([pBuffer], { type: photos[i].type || 'image/jpeg' });
              const pKey = `photo_${i}`;
              mgFormData.append(pKey, pBlob, photos[i].name || `${pKey}.jpg`);
              const item = { type: 'photo', media: `attach://${pKey}` };
              if (i === 0) {
                item.caption = telegramMessage.length > 1024 ? telegramMessage.substring(0, 1020) + '...' : telegramMessage;
                item.parse_mode = 'Markdown';
              }
              mediaList.push(item);
            }
            mgFormData.append('media', JSON.stringify(mediaList));

            let tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMediaGroup`, {
              method: 'POST',
              body: mgFormData
            });
            telegramResponse = await tgRes.json();
            if (telegramResponse.ok) {
              telegramSuccess = true;
            }
          }

          // Single Photo or fallback if sendMediaGroup was not used or failed
          if (!telegramSuccess) {
            const primaryPhoto = photos[0];
            const primaryBuffer = await primaryPhoto.arrayBuffer();
            const primaryBlob = new Blob([primaryBuffer], { type: primaryPhoto.type || 'image/jpeg' });
            const primaryName = primaryPhoto.name || 'intake_photo_1.jpg';

            // First attempt: with Markdown caption
            let photoFormData = new FormData();
            photoFormData.append('chat_id', targetChatId);
            if (threadId) photoFormData.append('message_thread_id', threadId);
            photoFormData.append('caption', telegramMessage.length > 1024 ? telegramMessage.substring(0, 1020) + '...' : telegramMessage);
            photoFormData.append('parse_mode', 'Markdown');
            photoFormData.append('photo', primaryBlob, primaryName);

            let tgRes = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
              method: 'POST',
              body: photoFormData
            });
            telegramResponse = await tgRes.json();

            // Fallback attempt: plain text caption
            if (!telegramResponse.ok) {
              photoFormData = new FormData();
              photoFormData.append('chat_id', targetChatId);
              if (threadId) photoFormData.append('message_thread_id', threadId);
              const plainCaption = telegramMessage.replace(/[*`_]/g, '');
              photoFormData.append('caption', plainCaption.length > 1024 ? plainCaption.substring(0, 1020) + '...' : plainCaption);
              photoFormData.append('photo', primaryBlob, primaryName);

              tgRes = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
                method: 'POST',
                body: photoFormData
              });
              telegramResponse = await tgRes.json();
            }

            // Fallback to personal chat if group dispatch was rejected
            if (!telegramResponse.ok && targetChatId !== PERSONAL_CHAT_ID) {
              photoFormData = new FormData();
              photoFormData.append('chat_id', PERSONAL_CHAT_ID);
              photoFormData.append('caption', telegramMessage.length > 1024 ? telegramMessage.substring(0, 1020) + '...' : telegramMessage);
              photoFormData.append('photo', primaryBlob, primaryName);

              tgRes = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
                method: 'POST',
                body: photoFormData
              });
              telegramResponse = await tgRes.json();
            }

            if (telegramResponse.ok) {
              telegramSuccess = true;
              // Send remaining photos sequentially if not grouped
              for (let i = 1; i < photos.length; i++) {
                try {
                  const extraPhoto = photos[i];
                  const extraBuffer = await extraPhoto.arrayBuffer();
                  const extraBlob = new Blob([extraBuffer], { type: extraPhoto.type || 'image/jpeg' });
                  const extraName = extraPhoto.name || `photo_${i + 1}.jpg`;

                  const extraFormData = new FormData();
                  extraFormData.append('chat_id', targetChatId);
                  if (threadId) extraFormData.append('message_thread_id', threadId);
                  extraFormData.append('caption', `📷 Additional Photo (${i + 1}/${photos.length}) — Ref: ${leadId}`);
                  extraFormData.append('photo', extraBlob, extraName);

                  await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
                    method: 'POST',
                    body: extraFormData
                  });
                } catch (err) {
                  console.error('Error dispatching extra photo:', err);
                }
              }
            }
          }

          if (telegramSuccess) {
            // If voice audio is present alongside photos, dispatch voice memo directly into the topic thread
            if (voiceAudio) {
              const audioCaption = `🎙️ *Client Voice Intake Memo* — Ref: \`${leadId}\` (${leadName})`;
              await sendAudioToTelegram(token, targetChatId, voiceAudio, audioCaption, threadId);
            }
            break;
          }
        } catch (e) {
          telegramResponse = { error: e.message };
        }
      }
    }

    // Step 3: If no photos attached but voice audio IS present, dispatch voice directly into the topic thread
    if (!telegramSuccess && voiceAudio) {
      for (const token of candidateTokens) {
        try {
          const audioRes = await sendAudioToTelegram(token, targetChatId, voiceAudio, telegramMessage, threadId);
          if (audioRes.ok) {
            telegramSuccess = true;
            telegramResponse = audioRes.res;
            break;
          } else if (targetChatId !== PERSONAL_CHAT_ID) {
            const fallbackRes = await sendAudioToTelegram(token, PERSONAL_CHAT_ID, voiceAudio, telegramMessage, null);
            if (fallbackRes.ok) {
              telegramSuccess = true;
              telegramResponse = fallbackRes.res;
              break;
            }
          }
        } catch (e) {
          telegramResponse = { error: e.message };
        }
      }
    }

    // Step 4: Fallback text message if photos & voice failed or were absent
    if (!telegramSuccess) {
      const attachmentsNotice = (photos.length > 0 || voiceAudio)
        ? `\n\n⚠️ *Notice:* Attachments (${photos.length} photo(s), ${voiceAudio ? '1 voice memo' : '0 audio'}) were submitted but media dispatch failed.`
        : '';
      const fullTextMessage = telegramMessage + attachmentsNotice;

      for (const token of candidateTokens) {
        try {
          const bodyPayload = {
            chat_id: targetChatId,
            text: fullTextMessage,
            parse_mode: 'Markdown'
          };
          if (threadId) bodyPayload.message_thread_id = threadId;

          const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload)
          });
          telegramResponse = await tgRes.json();
          if (telegramResponse.ok) {
            telegramSuccess = true;
            break;
          } else {
            // Unescaped retry
            bodyPayload.text = fullTextMessage.replace(/[*`_]/g, '');
            delete bodyPayload.parse_mode;
            const rawRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(bodyPayload)
            });
            const rawJson = await rawRes.json();
            if (rawJson.ok) {
              telegramSuccess = true;
              telegramResponse = rawJson;
              break;
            } else if (targetChatId !== PERSONAL_CHAT_ID) {
              // Direct fallback to personal chat
              const dmRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: PERSONAL_CHAT_ID, text: fullTextMessage.replace(/[*`_]/g, '') })
              });
              const dmJson = await dmRes.json();
              if (dmJson.ok) {
                telegramSuccess = true;
                telegramResponse = dmJson;
                break;
              }
            }
          }
        } catch (e) {
          telegramResponse = { error: e.message };
        }
      }
    }

    // Two-Stage Topic Dispatch: If full dictated notes exceeded caption truncation bounds, send complete text in topic thread
    if (telegramSuccess && (telegramMessage.length > 1000 || (notes && notes.length > 300 && notes !== 'No additional notes'))) {
      try {
        const fullScopeHeader = `📋 *Full Client Project Scope & Detailed Dictation:*\n\n${notes}`;
        await fetch(`https://api.telegram.org/bot${candidateTokens[0]}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: targetChatId,
            message_thread_id: threadId || undefined,
            text: fullScopeHeader.length > 4096 ? fullScopeHeader.substring(0, 4090) + '...' : fullScopeHeader,
            parse_mode: 'Markdown'
          })
        });
      } catch (scopeErr) {
        console.warn('Full scope topic follow-up notice failed:', scopeErr);
      }
    }

    const cleanChannelId = GROUP_CHAT_ID.toString().replace(/^-100/, '');
    const threadUrl = threadId ? `https://t.me/c/${cleanChannelId}/${threadId}` : null;

    // Step 5: Direct Priority Notification to John's personal chat (Immediate mobile buzz)
    if (candidateTokens.length > 0 && PERSONAL_CHAT_ID) {
      try {
        const plainMirrorText = `🔔 NEW INTAKE LEAD [${leadId}]\n` +
          `👤 Client: ${leadName}\n` +
          `📞 Contact: ${contact}\n` +
          `🔨 Scope: ${typeof service === 'string' && service.length > 80 ? service.substring(0, 80) + '...' : service}\n` +
          `📍 Location: ${city}\n` +
          (notes && notes !== 'No additional notes' ? `📝 Notes: ${notes.substring(0, 300)}\n` : '') +
          (threadUrl ? `🧵 Topic: ${threadUrl}` : `💬 Posted to DGC Supergroup`);

        // Send unescaped plain text to guarantee 0% failure on entities
        const dmRes = await fetch(`https://api.telegram.org/bot${candidateTokens[0]}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: PERSONAL_CHAT_ID,
            text: plainMirrorText
          })
        });
        const dmJson = await dmRes.json().catch(() => ({}));
        if (dmJson.ok) {
          telegramSuccess = true;
        }
      } catch (mErr) {
        console.warn('Personal chat direct notification notice:', mErr);
      }
    }

    return new Response(JSON.stringify({
      success: true,
      lead_id: leadId,
      thread_id: threadId,
      thread_url: threadUrl,
      telegram_dispatched: telegramSuccess,
      d1_logged: d1Logged,
      photos_count: photos.length,
      photos_dispatched: photos.length,
      has_voice_audio: !!voiceAudio,
      message: 'Intake lead processed and forwarded to Dondlinger General Contracting dispatch.'
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ...cors
      }
    });

  } catch (err) {
    return new Response(JSON.stringify({
      success: false,
      error: err.message || 'Intake processing error'
    }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        ...cors
      }
    });
  }
}

export async function onRequestOptions(context) {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(context.request)
  });
}
