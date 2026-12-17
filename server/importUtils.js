// Вспомогательные функции импорта оборудования из файла.
// Чистые функции без доступа к БД — удобно проверять отдельно.

const TRANSLIT = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
  'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
  'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
  'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch',
  'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya'
};

// Для сравнения ФИО: "Семыкин Р. Н." и "Семыкин Р.Н." должны совпадать,
// поэтому убираем все пробелы (в том числе неразрывные).
function normalizePerson(value) {
  return String(value == null ? '' : value)
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

function normalizeText(value) {
  return String(value == null ? '' : value)
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// "Семыкин Р. Н. - Зав.складом" → { name: 'Семыкин Р. Н.', position: 'Зав.складом' }
function parseMol(raw) {
  const s = String(raw == null ? '' : raw).replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = s.split(/\s+[-—–]\s+/);
  if (parts.length >= 2) {
    return { name: parts[0].trim(), position: parts.slice(1).join(' - ').trim() };
  }
  return { name: s, position: '' };
}

// Подбор типа по названию: сначала точное совпадение начала названия с типом
// (берём самый длинный тип), затем синонимы.
function detectType(name, types) {
  const n = normalizeText(name);
  if (!n) return null;

  let best = null;
  for (const t of types) {
    const tn = normalizeText(t.name);
    if (tn && n.startsWith(tn) && (!best || tn.length > best.length)) {
      best = { type: t, length: tn.length };
    }
  }
  if (best) return best.type;

  const synonyms = [
    ['системный блок', 'Системный блок'],
    ['источник бесперебойного питания', 'ИБП'],
    ['ибп', 'ИБП'],
    ['моноблок', 'Моноблок'],
    ['арм', 'АРМ'],
    ['смартфон', 'Смартфон'],
    ['маршрутизатор', 'Сетевое оборудование'],
    ['коммутатор', 'Сетевое оборудование'],
    ['точка доступа', 'Сетевое оборудование']
  ];
  for (const [key, typeName] of synonyms) {
    if (!n.startsWith(key)) continue;
    const found = types.find((t) => normalizeText(t.name) === normalizeText(typeName));
    if (found) return found;
  }
  return null;
}

// "Семыкин Р. Н." → "semykin.rn" (как сложилось в справочнике пользователей)
function suggestLogin(fullName) {
  const parts = String(fullName == null ? '' : fullName)
    .replace(/\u00A0/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const translit = (word) => [...word.toLowerCase()]
    .map((ch) => TRANSLIT[ch] ?? (/[a-z0-9]/.test(ch) ? ch : ''))
    .join('');

  if (!parts.length) return 'user';
  const surname = translit(parts[0].replace(/[^\p{L}\p{N}]/gu, ''));
  // Инициалы могут быть слитно ("Е.Ю.") — берём первую букву каждого через точку
  const initials = parts.slice(1)
    .map((p) => p.replace(/[^\p{L}\p{N}.]/gu, '')
      .split('.')
      .filter(Boolean)
      .map((seg) => translit(seg.charAt(0)))
      .join(''))
    .join('');
  return (surname + (initials ? '.' + initials : '')).toLowerCase() || 'user';
}

module.exports = { normalizePerson, normalizeText, parseMol, detectType, suggestLogin };
