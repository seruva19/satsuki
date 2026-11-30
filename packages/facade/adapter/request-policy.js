/** Optional UI-product request policy; inference itself has no domain classifier. */
import { checkPreflight } from '@satsuki/inference/inference/guardrails.js';

const NON_UI_PATTERNS = [
  // Harmful / exploit attempts
  { pattern: /(?:взлом|взломать|hack|exploit|bypass\s+security|sql\s+injection|ddos|payload)/i, reason: 'security' },
  // General knowledge questions
  { pattern: /^(?:кто такой|что такое|когда родился|столица\s+[а-яёa-z]+|who is|what is the capital|when was)/i, reason: 'knowledge' },
  // Pure math calculations without UI context
  { pattern: /^(?:сколько будет|посчитай|вычисли|calculate|what is)\s*[-+*/\d\s().^]+(?:\?)?$/i, reason: 'math' },
  // Jokes, essays, fiction
  { pattern: /(?:расскажи\s+(?:анекдот|шутку|историю|сказку)|tell\s+me\s+a(?:\s+\w+)?\s+(?:joke|story)|write\s+an?\s+essay|напиши\s+стих)/i, reason: 'chitchat' },
  // Non-UI script requests
  { pattern: /(?:напиши\s+(?:парсер|скрипт\s+на\s+python|bash\s+скрипт)|write\s+a\s+(?:python|bash|sql)\s+script\s+to)/i, reason: 'script' },
  // Pure greeting without UI instructions
  { pattern: /^(?:привет|здравствуй(?:те)?|добрый\s+(?:день|вечер|утро)|hello(?:\s+there)?|hi(?:\s+there)?|hey|good\s+morning)\s*[!.]*$/i, reason: 'greeting' },
];

export function checkUIRequest(request) {
  const validity = checkPreflight(request);
  if (!validity.allowed) return validity;
  for (const { pattern, reason } of NON_UI_PATTERNS) {
    if (pattern.test(request.trim())) {
      return { allowed: false, reason, refusalMessage: 'This adapter accepts interface generation requests.' };
    }
  }
  return { allowed: true };
}
