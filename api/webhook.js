module.exports = async (req, res) => {
  // للتحقق من أن البوت يعمل عند فتح الرابط في المتصفح
  if (req.method !== 'POST') {
    return res.status(200).send('Telegram AI Bot is running!');
  }

  const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const GEMINI_KEY = process.env.GEMINI_API_KEY;
  const SYSTEM_PROMPT =
    process.env.SYSTEM_PROMPT ||
    'أنت مساعد ذكي ترد باللغة العربية بأسلوب واضح ومختصر ومهذب.';

  if (!BOT_TOKEN || !GEMINI_KEY) {
    console.error('Missing TELEGRAM_BOT_TOKEN or GEMINI_API_KEY');
    return res.status(200).send('OK');
  }

  try {
    const update = req.body || {};
    const businessMsg = update.business_message;
    const normalMsg = update.message;
    const msg = businessMsg || normalMsg;

    // تجاهل التحديثات التي لا تحتوي على نص
    if (!msg || !msg.text) {
      return res.status(200).send('OK');
    }

    // في وضع Telegram Business: تجاهل الرسائل التي ترسلها أنت بنفسك
    if (businessMsg && businessMsg.from && businessMsg.from.id !== businessMsg.chat.id) {
      return res.status(200).send('OK');
    }

    const chatId = msg.chat.id;
    const userText = msg.text.trim();
    const businessConnectionId = businessMsg
      ? businessMsg.business_connection_id
      : undefined;

    // رد ترحيبي فوري عند الضغط على Start
    if (userText === '/start') {
      await sendTelegramMessage(
        BOT_TOKEN,
        chatId,
        'أهلاً بك! اكتب رسالتك أو استفسارك وسأرد عليك فوراً.',
        businessConnectionId
      );
      return res.status(200).send('OK');
    }

    // إرسال الرسالة إلى Gemini لتوليد الرد
    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: SYSTEM_PROMPT }]
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: userText }]
            }
          ]
        })
      }
    );

    const geminiData = await geminiRes.json();
    const replyText =
      geminiData?.candidates?.[0]?.content?.parts?.[0]?.text ||
      'عذراً، حدث خطأ مؤقت أثناء تجهيز الرد. يرجى المحاولة مرة أخرى.';

    await sendTelegramMessage(BOT_TOKEN, chatId, replyText, businessConnectionId);
  } catch (error) {
    console.error('Bot Error:', error);
  }

  return res.status(200).send('OK');
};

async function sendTelegramMessage(token, chatId, text, businessConnectionId) {
  const payload = {
    chat_id: chatId,
    text: text.slice(0, 4096)
  };

  if (businessConnectionId) {
    payload.business_connection_id = businessConnectionId;
  }

  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}
