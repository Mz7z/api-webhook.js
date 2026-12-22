const zlib = require('zlib');

const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15MB
const MAX_TEXT_CHARS = 60000;

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(200).send('Telegram AI Bot (Files & Office Ready) is running!');
  }

  const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();
  const SYSTEM_PROMPT = (
    process.env.SYSTEM_PROMPT ||
    'أنت مساعد ذكي وفطن وسريع البديهة، خبير في برامج أوفيس والملفات، ترد بالعربية بوضوح ودقة وإيجاز.'
  ).trim();

  if (!BOT_TOKEN || !GEMINI_KEY) {
    console.error('Missing TELEGRAM_BOT_TOKEN or GEMINI_API_KEY');
    return res.status(200).send('OK');
  }

  try {
    const update = req.body || {};
    const businessMsg = update.business_message;
    const normalMsg = update.message;
    const msg = businessMsg || normalMsg;

    if (!msg || (!msg.text && !msg.photo && !msg.document && !msg.voice && !msg.audio)) {
      return res.status(200).send('OK');
    }

    // في وضع Telegram Business: تجاهل الرسائل التي ترسلها أنت بنفسك
    if (businessMsg && businessMsg.from && businessMsg.from.id !== businessMsg.chat.id) {
      return res.status(200).send('OK');
    }

    const chatId = msg.chat.id;
    const businessConnectionId = businessMsg
      ? businessMsg.business_connection_id
      : undefined;

    if (msg.text && msg.text.trim() === '/start') {
      await sendTelegramMessage(
        BOT_TOKEN,
        chatId,
        'أهلاً بك! أرسل لي سؤالك، أو أرفق ملف (Excel / Word / PowerPoint / PDF / CSV) أو صورة أو رسالة صوتية وسأحللها وأساعدك فوراً.',
        businessConnectionId
      );
      return res.status(200).send('OK');
    }

    await sendTypingAction(BOT_TOKEN, chatId, businessConnectionId);

    const parts = [];
    const userPrompt = (msg.text || msg.caption || '').trim();

    if (msg.photo) {
      const largestPhoto = msg.photo[msg.photo.length - 1];
      const buffer = await downloadTelegramFile(BOT_TOKEN, largestPhoto.file_id);
      parts.push({
        inline_data: { mime_type: 'image/jpeg', data: buffer.toString('base64') }
      });
      parts.push({
        text: userPrompt || 'حلل هذه الصورة بدقة واستخرج ما فيها من نصوص أو جداول أو معلومات مهمة.'
      });
    } else if (msg.voice || msg.audio) {
      const media = msg.voice || msg.audio;
      if (media.file_size && media.file_size > MAX_FILE_BYTES) {
        await sendTelegramMessage(
          BOT_TOKEN,
          chatId,
          'حجم الملف الصوتي كبير (الحد الأقصى 15 ميجابايت).',
          businessConnectionId
        );
        return res.status(200).send('OK');
      }
      const buffer = await downloadTelegramFile(BOT_TOKEN, media.file_id);
      parts.push({
        inline_data: {
          mime_type: media.mime_type || 'audio/ogg',
          data: buffer.toString('base64')
        }
      });
      parts.push({
        text: userPrompt || 'استمع إلى هذه الرسالة الصوتية ونفّذ المطلوب أو أجب على ما فيها مباشرة.'
      });
    } else if (msg.document) {
      const doc = msg.document;
      if (doc.file_size && doc.file_size > MAX_FILE_BYTES) {
        await sendTelegramMessage(
          BOT_TOKEN,
          chatId,
          'حجم الملف يتجاوز الحد المسموح (15 ميجابايت). يرجى تقليل حجمه وإرساله مجدداً.',
          businessConnectionId
        );
        return res.status(200).send('OK');
      }

      const fileName = doc.file_name || 'file';
      const lowerName = fileName.toLowerCase();
      const mimeType = (doc.mime_type || '').toLowerCase();
      const buffer = await downloadTelegramFile(BOT_TOKEN, doc.file_id);

      if (mimeType === 'application/pdf' || lowerName.endsWith('.pdf')) {
        parts.push({
          inline_data: { mime_type: 'application/pdf', data: buffer.toString('base64') }
        });
        parts.push({
          text: userPrompt || `حلل ملف PDF المرفق (${fileName}) ولخّص أهم ما فيه أو نفّذ المطلوب.`
        });
      } else if (mimeType.startsWith('image/')) {
        parts.push({
          inline_data: { mime_type: mimeType, data: buffer.toString('base64') }
        });
        parts.push({
          text: userPrompt || `حلل الصورة المرفقة (${fileName}) واستخرج محتواها بدقة.`
        });
      } else if (lowerName.endsWith('.xlsx') || mimeType.includes('spreadsheetml')) {
        const extracted = extractXlsxText(buffer);
        parts.push({
          text: `محتوى ملف إكسل (${fileName}):\n${extracted}\n\nطلب المستخدم: ${userPrompt || 'حلل هذا الجدول ولخّص محتواه وأبرز أي ملاحظات أو أخطاء فيه.'}`
        });
      } else if (lowerName.endsWith('.docx') || mimeType.includes('wordprocessingml')) {
        const extracted = extractDocxText(buffer);
        parts.push({
          text: `محتوى مستند وورد (${fileName}):\n${extracted}\n\nطلب المستخدم: ${userPrompt || 'لخّص هذا المستند وحلل أهم نقاطه.'}`
        });
      } else if (lowerName.endsWith('.pptx') || mimeType.includes('presentationml')) {
        const extracted = extractPptxText(buffer);
        parts.push({
          text: `محتوى عرض باوربوينت (${fileName}):\n${extracted}\n\nطلب المستخدم: ${userPrompt || 'لخّص شرائح هذا العرض وأهم أفكاره.'}`
        });
      } else if (
        mimeType.startsWith('text/') ||
        /\.(csv|txt|json|xml|md|html|css|js|ts|py|sql|log)$/.test(lowerName)
      ) {
        const textContent = buffer.toString('utf8').slice(0, MAX_TEXT_CHARS);
        parts.push({
          text: `محتوى الملف (${fileName}):\n${textContent}\n\nطلب المستخدم: ${userPrompt || 'حلل محتوى هذا الملف ولخّص أهم ما فيه.'}`
        });
      } else if (lowerName.endsWith('.xls') || lowerName.endsWith('.doc') || lowerName.endsWith('.ppt')) {
        await sendTelegramMessage(
          BOT_TOKEN,
          chatId,
          'هذا الملف بصيغة أوفيس قديمة (xls / doc / ppt). يرجى حفظه بالصيغة الحديثة (xlsx / docx / pptx) أو PDF وإرساله مجدداً لأتمكن من قراءته بدقة.',
          businessConnectionId
        );
        return res.status(200).send('OK');
      } else {
        await sendTelegramMessage(
          BOT_TOKEN,
          chatId,
          'صيغة هذا الملف غير مدعومة حالياً. الصيغ المدعومة هي: Excel (.xlsx)، Word (.docx)، PowerPoint (.pptx)، PDF، CSV، TXT، الصور، والرسائل الصوتية.',
          businessConnectionId
        );
        return res.status(200).send('OK');
      }
    } else {
      parts.push({ text: userPrompt });
    }

    const result = await callGemini(GEMINI_KEY, SYSTEM_PROMPT, parts);
    const replyText = result.ok
      ? result.text
      : `عذراً، تعذر الاتصال بـ Gemini حالياً.\nالسبب:\n${result.error}`;

    await sendTelegramMessage(BOT_TOKEN, chatId, replyText, businessConnectionId);
  } catch (error) {
    console.error('Bot Error:', error);
  }

  return res.status(200).send('OK');
};

async function callGemini(apiKey, systemPrompt, parts) {
  const errors = [];

  const isSingleText = parts.length === 1 && parts[0].text;
  const interactionInput = isSingleText
    ? parts[0].text
    : parts.map((p) => {
        if (p.text) return { type: 'text', text: p.text };
        const mime = p.inline_data?.mime_type || 'application/octet-stream';
        const mediaType = mime.startsWith('image/')
          ? 'image'
          : mime.startsWith('audio/')
          ? 'audio'
          : 'document';
        return {
          type: mediaType,
          data: p.inline_data.data,
          mime_type: mime
        };
      });

  // 1) المحاولة الأساسية: Interactions API مع gemini-4-hydrogen
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        model: 'gemini-4-hydrogen',
        system_instruction: systemPrompt,
        input: interactionInput
      })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      let text = '';
      if (Array.isArray(data.outputs)) {
        text = data.outputs
          .filter((o) => !o || o.type !== 'thought')
          .map((o) => (typeof o === 'string' ? o : o?.text || ''))
          .filter(Boolean)
          .join('\n')
          .trim();
      } else if (typeof data.output === 'string') {
        text = data.output.trim();
      } else if (data.output?.text) {
        text = data.output.text.trim();
      }
      if (text) return { ok: true, text };
    }

    errors.push(`gemini-4-hydrogen: ${res.status} - ${data?.error?.message || 'empty'}`.slice(0, 140));
  } catch (err) {
    errors.push(`gemini-4-hydrogen: ${err.message || 'Network error'}`.slice(0, 140));
  }

  // 2) المحاولة الاحتياطية الأولى: generateContent مع gemini-3.5-flash-lite
  try {
    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts }]
        })
      }
    );

    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .filter((p) => !p.thought)
        .map((p) => p.text || '')
        .join('')
        .trim();
      if (text) return { ok: true, text };
    }

    errors.push(`gemini-3.5-flash-lite: ${res.status} - ${data?.error?.message || 'empty'}`.slice(0, 140));
  } catch (err) {
    errors.push(`gemini-3.5-flash-lite: ${err.message || 'Network error'}`.slice(0, 140));
  }

  // 3) المحاولة الاحتياطية الثانية: Interactions API مع gemini-3.5-flash-lite
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        model: 'gemini-3.5-flash-lite',
        system_instruction: systemPrompt,
        input: interactionInput
      })
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      let text = '';
      if (Array.isArray(data.outputs)) {
        text = data.outputs
          .filter((o) => !o || o.type !== 'thought')
          .map((o) => (typeof o === 'string' ? o : o?.text || ''))
          .filter(Boolean)
          .join('\n')
          .trim();
      } else if (typeof data.output === 'string') {
        text = data.output.trim();
      } else if (data.output?.text) {
        text = data.output.text.trim();
      }
      if (text) return { ok: true, text };
    }

    errors.push(`flash-lite (interactions): ${res.status} - ${data?.error?.message || 'empty'}`.slice(0, 140));
  } catch (err) {
    errors.push(`flash-lite (interactions): ${err.message || 'Network error'}`.slice(0, 140));
  }

  return { ok: false, error: errors.join('\n') };
}

function markdownToTelegramHtml(text) {
  const placeholders = [];
  let html = (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  html = html.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_, code) => {
    const idx = placeholders.length;
    placeholders.push(`<pre>${code.trim()}</pre>`);
    return `@@CODEBLOCK${idx}@@`;
  });

  html = html.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = placeholders.length;
    placeholders.push(`<code>${code}</code>`);
    return `@@CODEBLOCK${idx}@@`;
  });

  html = html
    .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
    .replace(/\*\*([\s\S]+?)\*\*/g, '<b>$1</b>')
    .replace(/^---$/gm, '──────────');

  html = html.replace(/@@CODEBLOCK(\d+)@@/g, (_, i) => placeholders[Number(i)]);
  return html;
}

async function downloadTelegramFile(token, fileId) {
  const infoRes = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${fileId}`);
  const infoData = await infoRes.json();
  if (!infoData.ok || !infoData.result?.file_path) {
    throw new Error('Failed to retrieve file path from Telegram');
  }
  const fileRes = await fetch(
    `https://api.telegram.org/file/bot${token}/${infoData.result.file_path}`
  );
  if (!fileRes.ok) throw new Error('Failed to download file from Telegram');
  return Buffer.from(await fileRes.arrayBuffer());
}

async function sendTypingAction(token, chatId, businessConnectionId) {
  const payload = { chat_id: chatId, action: 'typing' };
  if (businessConnectionId) payload.business_connection_id = businessConnectionId;
  await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }).catch(() => {});
}

async function sendTelegramMessage(token, chatId, text, businessConnectionId) {
  const MAX_LEN = 3800;
  const chunks = [];
  let remaining = text || '';

  while (remaining.length > MAX_LEN) {
    let splitIdx = remaining.lastIndexOf('\n', MAX_LEN);
    if (splitIdx < MAX_LEN * 0.5) splitIdx = MAX_LEN;
    chunks.push(remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx).trimStart();
  }
  if (remaining.length > 0) chunks.push(remaining);

  for (const chunk of chunks) {
    const htmlPayload = {
      chat_id: chatId,
      text: markdownToTelegramHtml(chunk),
      parse_mode: 'HTML'
    };
    if (businessConnectionId) htmlPayload.business_connection_id = businessConnectionId;

    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(htmlPayload)
    });

    if (!res.ok) {
      const plainPayload = { chat_id: chatId, text: chunk };
      if (businessConnectionId) plainPayload.business_connection_id = businessConnectionId;
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(plainPayload)
      });
    }
  }
}

function unzipEntries(buf) {
  const entries = new Map();
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);

  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('Invalid Office ZIP archive');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let offset = buf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) break;

    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);

    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || compSize === 0) continue;
    if (localHeaderOffset + 30 > buf.length) continue;

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      entries.set(name, compressed);
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(compressed));
    }
  }
  return entries;
}

function decodeXml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function extractXlsxText(buf) {
  const entries = unzipEntries(buf);
  const sharedStrings = [];

  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let siMatch;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      const cleaned = siMatch[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
      const texts = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tMatch;
      while ((tMatch = tRegex.exec(cleaned)) !== null) {
        texts.push(decodeXml(tMatch[1]));
      }
      sharedStrings.push(texts.join(''));
    }
  }

  const sheetFiles = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const output = [];
  let totalLen = 0;

  for (let i = 0; i < sheetFiles.length; i++) {
    const sheetXml = entries.get(sheetFiles[i]).toString('utf8');
    output.push(`=== ورقة ${i + 1} ===`);

    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
      const cells = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
      let cellMatch;
      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2];
        const refMatch = attrs.match(/\br="([^"]+)"/);
        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const ref = refMatch ? refMatch[1] : '';
        const type = typeMatch ? typeMatch[1] : '';

        let val = '';
        if (type === 's') {
          const vMatch = inner.match(/<v>(\d+)<\/v>/);
          if (vMatch) val = sharedStrings[Number(vMatch[1])] ?? '';
        } else if (type === 'inlineStr') {
          const tMatches = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)];
          val = tMatches.map((m) => decodeXml(m[1])).join('');
        } else if (type === 'b') {
          val = inner.includes('<v>1</v>') ? 'TRUE' : 'FALSE';
        } else {
          const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
          if (vMatch) val = decodeXml(vMatch[1]);
        }

        if (val !== '') {
          cells.push(ref ? `${ref}: ${val}` : val);
        }
      }

      if (cells.length > 0) {
        const line = cells.join(' | ');
        output.push(line);
        totalLen += line.length;
        if (totalLen > MAX_TEXT_CHARS) {
          output.push('... (تم اقتطاع باقي الصفوف لكبر حجم الجدول)');
          return output.join('\n');
        }
      }
    }
  }

  return output.join('\n') || 'الملف فارغ أو لا يحتوي على بيانات مقروءة.';
}

function extractDocxText(buf) {
  const entries = unzipEntries(buf);
  const docBuf = entries.get('word/document.xml');
  if (!docBuf) return 'لم يتم العثور على نص داخل مستند وورد.';

  const xml = docBuf.toString('utf8');
  const text = decodeXml(
    xml
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:tc>/g, ' | ')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text.slice(0, MAX_TEXT_CHARS);
}

function extractPptxText(buf) {
  const entries = unzipEntries(buf);
  const slides = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const output = [];
  for (let i = 0; i < slides.length; i++) {
    const xml = entries.get(slides[i]).toString('utf8');
    const slideText = decodeXml(
      xml
        .replace(/<\/a:p>/g, '\n')
        .replace(/<[^>]+>/g, '')
    )
      .replace(/\n{2,}/g, '\n')
      .trim();

    if (slideText) {
      output.push(`=== شريحة ${i + 1} ===\n${slideText}`);
    }
  }

  return output.join('\n\n').slice(0, M
