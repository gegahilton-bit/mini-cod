// Compares an answer with what code printed for it. One result can be written in many ways: "15:00" is
// 3 pm, "135" may be 2 hours and 15 minutes, and "2.6667" is 2⅔. So there are two questions to ask here:
// is the answer surely another result, and is it surely the same one? In case of doubt, both are a no.

import { nodesOf, withoutCorrections, withoutRounding } from './code-check.js';

// A time of day, such as 15:00, 3:00 p.m. or 3 o'clock.
const TIME = /(?<![\d:.,/-])([01]?\d|2[0-4])(?::([0-5]\d)(?::[0-5]\d)?(?:\s?[ap]\.?m\b\.?)?|\s?[ap]\.?m\b\.?|\s?o['’]clock)(?![\d:])/gi;

// 12,34,567.50 as in India, 1,234,567.50 or 1.234.567,50 or 1 234 567,50, and 1234567.50.
const NUMBER = /(\d\d?(?:,\d\d)+,\d{3}(?!\d)|\d{1,3}(?:[.,'’\s]\d{3})+(?!\d)|\d+)(?:[.,](\d+))?/g;
// Numbers in a row, such as 3, 5, 7 and 9.
const LIST = /[-−]?(?<!\d)\d+(?:\.\d+)?(?:, [-−]?\d+(?:\.\d+)?)+(?:,? (?:and|or|und|oder|et|ou|y|o|e|en) [-−]?\d+(?:\.\d+)?)?/g;
const PERCENT = String.raw`\s?(?:\\?%|per ?cent\b|prozent\b|pour ?cent\b|por ciento\b|per cento\b|procent\b)`;

// Units of time, in seconds or in months, in the languages that are asked for most.
const UNITS = [
  ['seconds', 0.001, /^(ms|milliseconds?|millisekunden?|millisecondes?)$/i],
  ['seconds', 1, /^(s|secs?|seconds?|sek|sekunden?|secondes?|segundos?|second[oi]|seconden)$/i],
  ['seconds', 60, /^(min|mins|minutes?|minuten?|minutos?|minut[oi]|minuut)$/i],
  ['seconds', 3600, /^(h|hrs?|hours?|std|stunden?|heures?|horas?|or[ae]|uur|uren)$/i],
  ['seconds', 86400, /^(d|days?|tage?n?|jours?|d[ií]as?|giorn[oi]|dag(en)?)$/i],
  ['seconds', 604800, /^(weeks?|wochen?|semaines?|semanas?|settiman[ae]|weken)$/i],
  ['months', 1, /^(months?|monate?n?|mois|mes(es)?|mes[ei]|maand(en)?)$/i],
  ['months', 12, /^(years?|jahre?n?|ans?|années?|años?|ann[oi]|jaar|jaren)$/i],
];

// The names of days and months in the same languages. Code prints them in English, also as "Fri Feb 14 2025".
const nameThem = (count, dateOf, options) => new Map(['en', 'de', 'fr', 'es', 'it', 'pt', 'nl'].flatMap((language) => (
  Array.from({ length: count }, (_, i) => [dateOf(i).toLocaleDateString(language, options).toLowerCase(), i]))));
const DAYS = nameThem(7, (i) => new Date(2024, 8, 1 + i), { weekday: 'long' });
const MONTHS = nameThem(12, (i) => new Date(2024, i, 1), { month: 'long' });
for (const month of 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')) MONTHS.set(month, [...MONTHS.keys()].findIndex((name) => name.startsWith(month)));

// Small numbers as words, in the same languages. Left out are "dos", "due", "sei" and "once", which are everyday words in another one.
const SPELLED = new Map([
  '', 'one eins', 'two zwei deux dois duas twee', 'three drei trois tres tre três drie', 'four vier quatre cuatro quattro quatro', 'five fünf cinq cinco cinque vijf',
  'six sechs seis zes', 'seven sieben sept siete sette sete zeven', 'eight acht huit ocho otto oito', 'nine neun neuf nueve nove negen', 'ten zehn dix diez dieci dez tien',
  'eleven elf onze undici', 'twelve zwölf douze doce dodici doze twaalf',
].flatMap((words, number) => words.split(' ').map((word) => [word, number])));

// An answer that begins with yes or no, in the same languages, and code that prints nothing else.
// "Si" is a yes in front of a comma only, and an "if" in "Si un stylo coûte …". "No problem!" says nothing.
const YES_OR_NO = String.raw`(?:(yes|ja|oui|sí|sì|sim?(?=\W*(?:$|\n)|\s*[,.!:;*–—]|\s+-)|true)|no(?!\s+(?:problem|worries|matter|doubt)\b)|nein|non|não|nee|false)(?![\p{L}\d])`;
const VERDICT = new RegExp(String.raw`^[^\p{L}\d]*${YES_OR_NO}`, 'iu');
const PRINTED_VERDICT = new RegExp(String.raw`(?<![\p{L}\d])${YES_OR_NO}[\s.!)]*$`, 'iu'); // At the end of a line.
const NOT = /(?<!\p{L})(not|no|\p{L}+n['’]t|nicht|kein\p{L}*|pas|non|não|niet|geen)(?!\p{L})/iu;

// Polite ways to ask for something else than a yes: "Can you …", "Does anyone know …", "Can I get the total …", "Können Sie mir …", "Kan je me …".
const POLITE = String.raw`(?!\s+(?:you|(?:some|any)(?:one|body)\s+(?:please\s+)?(?:tell|help|explain|calculate|work|know|say|give)|(?:i|we)\s+(?:please\s+)?(?:have|get|see|know)\s+the\s+(?:sum|total|result|answer|number|price|cost|average|mean|difference))\b)`;
const POLITE_KANN = String.raw`(?!\s+(?:(?:sie|du|ihr|man|jemand)\s+)?(?:mir|uns|bitte)\b)`;
const POLITE_KAN = String.raw`(?!\s+(?:je|jij|u|iemand)\s+(?:me|mij|ons|even)\b)`;
const ASKS_YOU = /(?:^|[.!?¿:\n][^\S\n]*)(?:(?:can|could|will|would) you|kannst du|können sie|könntest du|könnten sie|(?:peux|pourrais)-tu|(?:pouvez|pourriez)-vous|(?:me )?puedes?|(?:me )?podrías?|puoi|può|potresti|k[au]n (?:je|jij|u)|kunt u|zou (?:je|u))(?!\p{L})/iu;

// Questions that want a yes or no, or someone: "Is £40 enough?" and "Who pays more?". But not "Do 28 × 1.35 for me" or "Was kosten 28 Stifte?".
const FOR_WORDS = new RegExp(String.raw`(?:^|[.!?¿:\n][^\S\n]*|^(?:if|when|wenn|si|se|als) .*?,\s*)(?:(?:is|are|am|were|do(?=\s+(?:i|we|they|these|those)\b|\s+\p{L}[^.!?:\n]*\?)|does|did|can|could|will|would|has|have|should)${POLITE}`
  + String.raw`|was(?!\s(?:ist|sind|war|kost|mach|wär|wird|ergibt|bekomm|zahl|muss))|who|whose|wer|wem|wessen|qui|qui[eé]n(?:es)?|chi|quem|ist|sind|war|waren|hat|habe|haben|(?:kann|können)${POLITE_KANN}|reicht|reichen|gibt`
  + String.raw`|est|est-ce|sont|peut|puis-je|es|son|era|hay|puedo|basta|bastan|è|sono|posso|bastano|é|são|há|zijn|kan${POLITE_KAN}|heb|heeft)(?!\p{L})`, 'iu');
// Words for comparing two things, and questions that ask which of them is it.
const COMPARED = 'more|less|fewer|better|worse|cheaper|larger|bigger|greater|smaller|higher|lower|longer|shorter|faster|slower|older|younger|earlier|later|heavier|lighter|further|closer'
  + '|mehr|weniger|besser|günstiger|billiger|teurer|größer|kleiner|höher|länger|kürzer|schneller|langsamer|älter|jünger|früher|später|schwerer|leichter'
  + '|plus|moins|meilleure?|mieux|más|menos|mejor|mayor|menor|più|meno|meglio|migliore|maggiore|minore|melhor|maior|meer|minder|beter|goedkoper|groter|langer|sneller';
const WHICH_ONE = new RegExp(String.raw`(?<!\p{L})(?:which|what|welche\p{L}*|was|quel\p{L}*|lequel|laquelle|qu[eé]|cu[áa]l(?:es)?|quale|qual|cosa|welke?|wat)(?!\p{L})[^.?!\n\d]{0,60}(?<!\p{L})(?:${COMPARED})(?!\p{L})`, 'iu');
const WHICH = /(?<!\p{L})(?:which(?!\s\w*(?:day|date|month|year|time|number|percentage|amount)\b)|cheapest|best (?:deal|value|buy|offer)|compar\p{L}*|vergleich\p{L}*)(?!\p{L})/iu;
const HOW_MANY = /(?<!\p{L})(?:how (?:many|much|long|old|far|often|big|tall|heavy|fast)|what(?:['’]s| is| are| was| will be) the (?:sum|total|average|mean|median|number|difference|product|result|price|cost|area|volume|chance|probability|percentage|remainder|value)|wie ?viele?|wie (?:lange|alt|weit|oft|groß|hoch|schwer|schnell)|combien|cu[áa]nt[oa]s?|quant[oiae]s?|hoe ?veel|hoe (?:lang|oud|ver|vaak))(?!\p{L})/iu;
// "Of" is Dutch for "or", and "o" is Spanish and Italian for it. In front of the options, there are other words of these languages.
const OR = String.raw`(?<!\p{L})(?:or|vs|versus|oder|ou|eller|czy|lub|nebo|veya|или|або)(?!\p{L})|\sof\s(?<=(?<!\p{L})(?:wat|welke?|voor)(?!\p{L}).*\sof\s)|\so\s(?<=(?<!\p{L})(?:qu[eé]|cu[áa]l|más|più|quale|cosa|che)(?!\p{L}).*\so\s)`;
const BETWEEN_OPTIONS = new RegExp(String.raw`[;:?!\n]|[.,](?=\s|$)|${OR}|(?<!\p{L})(?:and|with|to|und|mit|et|avec|y|con|e|com|en|met)(?!\p{L})(?<=(?:compar|vergleich).*)`, 'iu');
const LONGEST_CHOICE = 2000;
const isCompared = (word) => new RegExp(`^(?:${COMPARED}|cheapest|best)$`, 'i').test(word);
const THAN = /(?<!\p{L})(?:than|als|que|che|dan)(?!\p{L})/iu;
// Words around a choice that say nothing about it.
const LINKING = new RegExp('^(?:that|this|these|than|then|with|from|which|while|whereas|since|because|compared|versus|therefore|thus|hence|overall|means|makes|making|would|have|only|just|each|also'
  + '|about|around|approximately|roughly|nearly|almost|exactly|slightly|option|choice|offer|answer|result|costs?|price|total|unit|grams?|kilo(?:gram)?s?|lit(?:re|er)s?|(?:centi)?met(?:re|er)s?|square|pounds?|pence|euros?|cents?|dollars?'
  + '|damit|daher|somit|dann|etwa|rund|circa|ungefähr|donc|alors|environ|entonces|para|aproximadamente|quindi|allora|então|portanto)$');

// Roots, multiples of π, and sizes put together from two units, such as 5 feet 11 inches.
const UNCLEAR = /[π√]|\\(pi|sqrt)\b|\d\s?['′’]\s?\d\d?\s?["″”]|\d\s?(feet|foot|ft|yards?|miles?|stone|pounds?|lbs?|dollars?|euros?|cups?|gallons?|quarts?|pints?|k?m|kg|l)\b\.?(,|\s|and)*\d/i;

// ---------------------------------------------------------------- another result

/**
 * True when an answer gives another day, time or number than the code that was run for it. What is repeated
 * from the question or belongs to a block of code does not count. Single digits are often written as words,
 * so when the code printed nothing longer, no numbers are compared.
 */
export function contradicts(outputs, answer, question) {
  const [output, text, asked] = [withoutCorrections(outputs.join('\n')), withoutListNumbers(answer), question].map(plain);
  const differs = (find) => {
    const [printed, given, known] = [output, text, asked].map((where) => [...new Set(find(where))]);
    return printed.length === 1 && !given.some((one) => isSameName(one, printed[0])) && given.filter((one) => !known.some((other) => isSameName(one, other))).length === 1;
  };
  const rest = withoutTimes(output);
  if (differs(weekdays) || (!/\d/.test(rest) && differs(times)) || (!/\d/.test(withoutDates(rest)) && differs(dates))) return true;
  if (!numbers(rest).some((number) => short(number).length > 1)) return false;
  if (shareNumber(text, output, asked) || UNCLEAR.test(text) || durations(text).some(({ mixed }) => mixed)) return false;
  const known = [...numbers(asked), ...pieces(asked)].map(short);
  return numbers(withoutTimes(withoutCode(text))).map(short).some((digits) => digits && !known.includes(digits));
}

// "About 5" and "1 million". Any other single digit is not a longer number, rounded.
const ROUGH = new RegExp(String.raw`(?:(?<!\p{L})(?:about|around|approx\p{L}*|roughly|nearly|almost|circa|ca|etwa|rund|fast|knapp|ungefähr|environ|presque|casi|unos|aprox\p{L}*|quasi|cerca de|ongeveer|bijna)\.?|[≈~]|\\approx)\s*\d`
  + String.raw`|\d\s?(?:k|hundred|thousand|tausend|mil(?:le|a)?|mio|mrd|\p{L}*(?:illi|ilio|ilia)\p{L}*)(?!\p{L})`, 'iu');

function shareNumber(text, output, asked) {
  const singleIn = (some) => numbers(some).filter((number) => /^\d$/.test(number));
  const these = [...without(singleIn(asked), numbers(text)), ...without(meant(asked), meant(text))];
  const those = [...numbers(output), ...meant(output)];
  const whole = those.filter((one) => /\d\.\d/.test(one)).flatMap((one) => [Math.floor(one), Math.ceil(one)]); // 17.17 boxes may be 18, or 17.
  if (these.some((one) => whole.includes(Number(one)))) return true;
  const long = ROUGH.test(text) ? these : without(singleIn(text), these); // The 1 of "1st" is not 102, rounded.
  if (long.some((one) => those.some((other) => looksSame(one, other)))) return true;
  const parts = pieces(output).map(short); // "120,345" may also be two numbers.
  return pieces(text).some((piece) => parts.includes(short(piece)));
}

/** What the numbers of a text also say: 1/8 is 0.125, "12% more" is 1.12 times as much, and 2 hours and 15 minutes are 135 minutes. */
function meant(text) {
  const shares = [...text.matchAll(new RegExp(String.raw`(?<!\d)(\d+(?:[.,]\d+)?)${PERCENT}`, 'gi'))].map(([, share]) => Number(share.replace(',', '.')));
  return [
    ...[...text.matchAll(/(?<!\d)(\d+)\s*\/\s*(\d+)(?![\d$)\\\s]*[=≈])/g)].map(([, a, b]) => a / b), // Before "=" it is not a result.
    ...shares.flatMap((share) => [100 + share, 100 - share]),
    ...durations(text).flatMap(({ means }) => means.map(({ value }) => value)),
  ].filter(Number.isFinite).map((value) => String(Number(value.toPrecision(15))));
}

/**
 * The same number, also when one of the two is rounded, or is a share or a million times as much: 0.125 is
 * 12.5%, and 1,234,567 is about 1.2 million.
 */
function looksSame(one, other) {
  const [these, those] = [one, other].map((number) => (number.includes('.') ? number.replace(/^[0.]+|\./g, '') : short(number))); // 400.00 is not 397.80 rounded, but 400 may be.
  const [a, b] = [Number(`0.${these}`), Number(`0.${those}`)];
  const near = (digits) => 0.50001 * 10 ** -Math.max(2, digits);
  return Math.abs(a - b) <= near(Math.min(these.length, those.length))
    || Math.abs(a * 10 - b) <= near(these.length - 1) || Math.abs(b * 10 - a) <= near(those.length - 1); // 99.96 may become 100.
}

// ---------------------------------------------------------------- the same result

/**
 * True when an answer ends with what code printed last, and has all the other results as well. The end is what
 * is in bold, or else the last line, as far as it says more than the question. A list needs the same numbers in
 * the same order. With `before`, the answer must not end with what that said instead.
 */
export function confirms(output, answer, question, before = '') {
  const [printed, asked] = [withoutRounding(output), question].map(plain);
  const earlier = proseOf(before);
  let given = proseOf(answer);
  if (!hasSameLists(given, printed, asked)) return false;
  if (!dates(printed).length) given = withDaysOnly(given, asked); // "Which Mondays are there in March?" Code may answer 2, 9 and 16.
  const explained = output.match(/\(In get(Day|Month)\(\), .+?\.\)/g) ?? []; // Added by code-check.js. The names count, not the numbers.
  const known = resultsIn([asked, ...explained.map((note) => note.replace(/\p{L}/gu, ''))].join('\n'));
  const isWritten = ({ written }) => written.every((one) => known.some((other) => other.written.includes(one)));
  const isMeant = (one) => known.some((other) => agree(one, other, isExactly));
  // "How many minutes are 2 hours?" already says the result in another way. Then that is news as well.
  const isConverted = resultsIn(printed).every(isMeant) && !resultsIn(printed).every(isWritten);
  const newIn = (text) => resultsIn(text).filter((one) => !isWritten(one) && (isConverted || !isMeant(one)));
  const results = newIn(printed);
  const last = results.length > 1 ? printed.split('\n').map(newIn).findLast((found) => found.length) ?? results : results;

  const isResult = (one) => results.some((other) => agree(one, other));
  const saidIn = (text) => resultsIn(text).filter((one) => !isWritten(one) && (isResult(one) || !isMeant(one)));
  if (isChoice(asked) || (!results.length && !saidIn(given).length)) { // The numbers that led to a choice may be in other units.
    const [pick, made] = picksIn([given, printed], asked);
    const said = pick ? saidIn(results.length ? pick.sentence : pick.end) : [];
    return pick ? pick.option === made?.option && (!said.length || said.some(isResult)) : !isChoice(asked) && isSameList(given, printed);
  }
  if (!saidIn(given).length) given = inDigits(given);
  const endOf = (text) => {
    const isNews = (part) => saidIn(part).length > 0;
    const bold = boldIn(text).filter(isNews);
    const end = bold.length ? bold : text.split('\n').filter(isNews).slice(-1);
    return end.flatMap((part) => saidIn([part.split(EQUALS).at(-1), part].find(isNews))); // Of "64 - 9.6 = 54.4" only the 54.4.
  };
  const [all, end] = [resultsIn(given), endOf(given)];
  return end.some((one) => last.some((other) => agree(one, other))) && (!isConverted || end.every(isResult))
    && results.every((one) => !all.some(({ kind }) => kind === one.kind) || all.some((other) => agree(one, other)))
    && !end.some((one) => !isResult(one) && endOf(earlier).some((other) => agree(one, other)));
}

/** The numbers of each option in "Which pizza is cheaper, 30 cm for £9 or 40 cm for £14?", without those that several have. It takes two. A question with a whole file in it has none. */
function optionsIn(question) {
  if (question.length > LONGEST_CHOICE) return [];
  const parts = question.split(BETWEEN_OPTIONS).map(resultsIn);
  const options = parts.map((part) => part.filter((one) => !parts.some((other) => other !== part && isAmong(one, other)))).filter(({ length }) => length);
  return options.length > 1 ? options : [];
}

/** True for a question that has several options with numbers, and asks for one of them. */
const isChoice = (question) => optionsIn(question).length > 0 && (WHICH_ONE.test(question) || ((WHICH.test(question) || new RegExp(OR, 'iu').test(question)) && !HOW_MANY.test(question)));

/**
 * The option that a text picks in the `end`, as in "The 40 cm pizza is cheaper than the other". Null when that is not
 * clear: it names several, says "not", or has words that are not in the question, such as "more expensive".
 */
function pickIn(text, question, options) {
  const namedIn = (part) => options.filter((option) => resultsIn(part).some((one) => isAmong(one, option)));
  const wordsIn = (part) => part.toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  const isAsked = (word) => LINKING.test(word) || question.toLowerCase().includes(word.slice(0, 5));
  const sentences = text.split(/\n|[.!?;](?=\s|$)/);
  const at = sentences.findLastIndex((one) => namedIn(one).length);
  if (at < 0) return null;
  const sentence = sentences[at];
  const end = boldIn(sentence).findLast((part) => namedIn(part).length) ?? sentence.split(THAN)[0];
  // "- 40 cm: £14" may be one line of several. Then no other option may be in the text.
  const isLine = /^\s*[-*+•]\s/.test(sentence) || (/:/.test(sentence) && namedIn(sentence.split(':')[0]).length > 0) || !resultsIn(end).every((one) => isAmong(one, options.flat()));
  const [option, ...others] = namedIn(isLine ? text : end);
  const goesOn = sentences.slice(at + 1).some((later) => wordsIn(later).some((word) => isCompared(word) && isAsked(word))); // "So the small one is cheaper."
  return option && !others.length && !goesOn && !NOT.test(sentence) && wordsIn(sentence).every(isAsked) ? { option, end, sentence } : null;
}

const picksIn = (texts, question) => {
  const options = optionsIn(question);
  return texts.map((text) => pickIn(text, question, options));
};

/** True when a text ends with the same numbers in the same order as were printed, such as those of the question, sorted. */
function isSameList(given, printed) {
  const list = resultsIn(given.replace(/\*/g, '').match(LIST)?.at(-1) ?? '');
  const isSame = (other) => list.length === other.length && list.every((one, index) => agree(one, other[index], isExactly));
  return list.length > 2 && [printed.trim().split('\n').at(-1), printed].map(resultsIn).some(isSame); // On one line, or each on its own.
}

/**
 * Whether an output can be held against an answer: both have a result that is not in the question, or both make a
 * choice. "true" and "97 is a prime number" say nothing about any other answer.
 */
export function canCompare(output, answer, question) {
  const [printed, given, asked] = [withoutRounding(output), withoutListNumbers(withoutCode(answer)), question].map(plain);
  if (isChoice(asked)) {
    const [pick, made] = picksIn([given, printed], asked);
    return Boolean(pick && made) && (pick.option !== made.option || confirms(output, answer, question));
  }
  const newIn = (text) => resultsIn(text).filter(isNewTo(question));
  return (newIn(printed).length > 0 && [given, inDigits(given)].some((text) => newIn(text).length > 0)) || confirms(output, answer, question);
}

/** True when an answer picks one of the options in a question, false when that is not clear, and null when there is nothing to choose from. */
export const makesChoice = (answer, question) => (isChoice(plain(question)) ? Boolean(picksIn([proseOf(answer)], plain(question))[0]) : null);

/** Whether an answer comes down to words, such as yes, no or a name. Its numbers can be right then, and still the answer wrong. */
export const isInWords = (answer, question) => verdictOf(answer) !== undefined || FOR_WORDS.test(question) || (WHICH_ONE.test(question) && !isChoice(plain(question)));

/** True or false for the first paragraph that begins with a yes or a no, and undefined if there is none. */
function verdictOf(text) {
  const verdict = text.split(/\n\s*\n/).map((part) => part.match(VERDICT)).find(Boolean);
  return verdict && Boolean(verdict[1]);
}

/**
 * True when an answer comes down to words that the code has not printed: a yes or no, a name, or one of two offers.
 * Its numbers can be right then, and still the answer wrong, as in "No, 5 hours are not enough: it takes 4.8 hours."
 */
export function concludes(outputs, answer, question) {
  const output = plain(withoutRounding(outputs.at(-1) ?? '')).trim();
  if (!output) return false;
  if (isChoice(plain(question))) {
    const [pick, made] = picksIn([proseOf(answer), output], plain(question));
    return !made || Boolean(pick && pick.option !== made.option);
  }
  if (!isInWords(answer, question) || (ASKS_YOU.test(question) && verdictOf(answer))) return false; // "Yes, that is £37.80."
  const line = output.split('\n').findLast((one) => PRINTED_VERDICT.test(one));
  if (!line) {
    const [printed, given] = [output, plain(answer)].map(weekdays);
    const isDay = new Set(printed).size === 1 && given.includes(printed[0]);
    return !isDay && !(/^\p{L}+$/u.test(output) && answer.toLowerCase().includes(output.toLowerCase()));
  }
  // "Enough: true" is about the question. "Divisible by 7: true" does not say whether 91 is a prime number.
  const by = line.match(/(?:(?<!\p{L})(?:by|durch|par|por|per|door)|%)\s*(\d+)/iu)?.[1];
  if (by && !numbers(question).includes(by)) return true;
  const isYes = saysYes(answer, question);
  return isYes !== undefined && isYes !== Boolean(line.match(PRINTED_VERDICT)[1]);
}

/** Whether an answer says yes to a question, also as in "91 is not a prime number". Undefined if that is not clear. */
function saysYes(answer, question) {
  const said = verdictOf(answer);
  if (said !== undefined) return said;
  const words = question.toLowerCase().match(/\p{L}{5,}/gu) ?? [];
  const last = proseOf(answer).toLowerCase().split(/\n|[.!?;](?=\s|$)/).findLast((one) => words.some((word) => one.includes(word)));
  return last && !NOT.test(last.slice(0, Math.min(...words.map((word) => last.indexOf(word)).filter((at) => at >= 0))));
}

/** True when an answer begins with yes and code printed false, or the other way round. */
export function opposes(outputs, answer) {
  const output = withoutRounding(outputs.at(-1) ?? '');
  const [printed, said] = [output, answer].map(verdictOf);
  return printed !== undefined && said !== undefined && /^\P{L}*\p{L}+\P{L}*$/u.test(output) && printed !== said;
}

/** False when an answer has numbers of a printed list in another order, or with others in between. It may also repeat a list from the question. */
function hasSameLists(given, printed, asked) {
  const read = (text) => text.replace(/−/g, '-').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const [those, known] = [printed, asked].map(read);
  const isIn = (list, all) => {
    let next = 0;
    return list.every((one) => (next = all.indexOf(one, next) + 1));
  };
  const lists = [...given.replace(/\*/g, '').matchAll(LIST)].map(([list]) => read(list)).filter((list) => {
    const shared = list.filter((one) => those.includes(one)).length;
    return shared > 2 && shared * 2 >= list.length;
  });
  return !lists.length || (lists.some((list) => isIn(list, those)) && lists.every((list) => isIn(list, those) || isIn(list, known)));
}

const boldIn = (text) => [...text.matchAll(/\*\*(.+?)\*\*/g)].map(([, part]) => part);
/** Where to look for what an answer says in the end: in what is in bold, or else in its lines. */
const partsOf = (text) => (boldIn(text).some((part) => resultsIn(part).length) ? boldIn(text) : text.split('\n'));
const EQUALS = /[=≈]|\\approx\b/;

/**
 * True when an answer seems to have another result than code, also when that is a single digit. This is a reason
 * to look again, and to say that nothing is confirmed. To tell someone that an answer is wrong takes `contradicts`.
 */
export function differs(outputs, answer, question) {
  if (contradicts(outputs, answer, question)) return true;
  if (isChoice(plain(question))) {
    const [pick, made] = picksIn([proseOf(answer), plain(withoutRounding(outputs.at(-1) ?? ''))], plain(question));
    return Boolean(pick && made) && pick.option !== made.option;
  }
  const [result, ...more] = resultsIn(plain(withoutRounding(outputs.join('\n'))));
  if (more.length || result?.kind !== 'number' || !result.written.every((one) => Number.isInteger(one) && Math.abs(one) < 10)) return false;
  const said = resultsIn(inDigits(proseOf(answer)).replace(LIST, ' ')); // Without lists, such as the places of a letter: 3, 5, 7 and 9.
  return said.some(isNewTo(question)) && !said.some((one) => agree(one, result));
}

/**
 * True when an answer states a result: a number, day, date or time that is not in the question. In a long
 * answer, models put it at the start, at the end or in bold. In a short one, it can be anywhere or be a word.
 */
export function statesResult(answer, question) {
  const text = proseOf(answer);
  const lines = text.split('\n').filter((line) => line.trim());
  const isNews = (part = '') => resultsIn(part).some(isNewTo(question));
  return [lines[0], lines.at(-1), ...boldIn(text)].some(isNews) || (text.length < 200 && isNews(inDigits(text)));
}

/**
 * True when an answer comes down to one result. "Yes, 97 is a prime number" has none, and where there is a table or
 * a list of them, another program hardly ever prints the same.
 */
export function hasOneResult(answer, question) {
  const [text, isNew] = [proseOf(answer), isNewTo(question)];
  const [last] = [text, inDigits(text)].map((all) => all.split('\n').findLast((line) => resultsIn(line).some(isNew))).filter(Boolean);
  return Boolean(last) && !/^[^\S\n]*\|.+\|[^\S\n]*$/m.test(text) && !/^\s*[-*+•]\s/.test(last) && !(last.match(LIST) ?? []).some((list) => list.match(/\d+(?:\.\d+)?/g).length > 3);
}

/** The last line of an answer that has a result in it, or else its last line. Without the signs for bold text, formulas and lists, and not too long. */
export function resultLine(answer, question) {
  const lines = withoutListNumbers(withoutCode(answer)).split('\n').filter((line) => /[\p{L}\d]/u.test(line));
  const line = lines.findLast((one) => resultsIn(plain(one)).some(isNewTo(question))) ?? lines.at(-1) ?? '';
  const words = line.replace(/^\s*[-+*•>]\s|\\[a-z]+|[*`$#{}\\]/gi, '').replace(/\s+/g, ' ').trim();
  return words.length > 160 ? `…${words.slice(-160)}` : words;
}

const isNewTo = (question) => {
  const known = resultsIn(plain(question)).flatMap(({ written }) => written);
  return ({ written }) => !written.every((one) => known.includes(one));
};

/** True when a text has a calculation in it, such as "28 × 1.35 = 37.80" or "Total = 28 × 1.35". Ranges, as in "2–3 cups = 600 ml", and 3 × 10^8 are none. */
export function calculates(text) {
  const lines = plain(withoutCode(text)).replace(/`[^`\n]*`/g, '').replace(/(×|\*|·|\\times|\\cdot)\s*10\s*(\^|[⁻⁰¹²³⁴-⁹])/g, ' ').split('\n');
  return lines.some((line) => {
    const sides = line.split(EQUALS);
    const between = (side) => side.slice(side.search(/\d/), side.search(/\d\D*$/)); // From the first number to the last one.
    return sides.length > 1 && sides.some((side) => /[+×÷*/·−]|\s[–-]\s|\\(times|div|cdot)\b|\}\{/.test(between(side)));
  });
}

/** Everything in a text that can be a result: what is written, and all that it can mean. 15% is 15 or 0.15, and 2:15 may be 135 minutes. */
function resultsIn(text) {
  if (!/[\p{L}\d]/u.test(text)) return [];
  const found = [
    ...weekdays(text).map((day) => ({ kind: 'day', written: [day], means: [day] })),
    ...dates(text).map((date) => ({ kind: 'date', written: [date], means: [date] })),
  ];
  const add = (written, means, sign = 1) => found.push({
    kind: 'number', written: written.map((one) => one * sign), means: means.map((one) => (typeof one === 'string' ? one : { ...one, value: one.value * sign })),
  });
  let rest = withoutDates(text);
  for (const [all, hour, minute = 0] of rest.matchAll(TIME)) add([hour, minute], [...times(all), ...lengths('seconds', hour * 3600 + minute * 60, 60)]);
  rest = withoutTimes(rest);
  for (const { written, means, start, end } of durations(rest).reverse()) {
    add(written, means);
    rest = `${rest.slice(0, start)} ${rest.slice(end)}`;
  }
  rest = rest.replace(/(?<!\d)(\d+)\s*\/\s*(\d+)/g, (all, a, b, index, whole) => {
    add([a, b], [{ value: a / b, unit: 1e-9 }], signOf(whole, index));
    return ' ';
  });
  for (const { 0: all, 1: whole, 2: part, index } of rest.matchAll(NUMBER)) {
    const means = [measure(whole, part)];
    const written = [means[0].value];
    if (!part && /^\d{1,3}[.,]\d{3}$/.test(whole)) means.push(measure(...whole.split(/[.,]/))); // 1.234 can be either.
    const after = rest.slice(index + all.length);
    if (new RegExp(`^${PERCENT}`, 'i').test(after)) means.push(...means.map(({ value, unit }) => ({ value: value / 100, unit: unit / 100 })));
    if (/^\s?(million(en|s)?|mio|millones|milioni)\b/i.test(after)) means.push(...means.map(({ value, unit }) => ({ value: value * 1e6, unit: unit * 1e6 })));
    add(written, means, signOf(rest, index));
  }
  return found;
}

/** -1 when the minus before a number belongs to it. In "12 - 7", "5–7" and a list with "- 7 apples" it does not. */
const signOf = (text, index) => (/(?<![\p{L}\d)\]}%])(?<![\d)\]}%]\s)[-−–][$£€]?$/u.test(text.slice(Math.max(0, index - 4), index)) ? -1 : 1);

/** A number, and how much its last digit is worth. */
const measure = (whole, part = '') => ({ value: Number(`${whole.replace(/\D/g, '')}.${part}`), unit: 10 ** -part.length });

const isAmong = (one, others) => others.some((other) => agree(one, other, isExactly));
const agree = (one, other, isSame = isAbout) => one.means.some((a) => other.means.some((b) => (typeof a === 'string' || typeof b === 'string' ? isSameName(a, b) : isSame(a, b))));

const isSameName = (one, other) => typeof one === typeof other && (one.endsWith(other) || other.endsWith(one)); // A date may be without its year.
const isExactly = (one, other) => Math.abs(one.value - other.value) < Math.min(one.unit, other.unit) * 0.999999;

/**
 * The same number as far as both are written out: 11.142857 is 11.14, but 397.80 is not 400. And 17.17 boxes may be 18,
 * or 17. Small numbers are far apart, though: 2.1 is not 3, and 21:57 is not one day.
 */
function isAbout(one, other) {
  const [off, unit] = [Math.abs(one.value - other.value), Math.max(one.unit, other.unit)];
  const near = Math.min(one.near ?? 0.1, other.near ?? 0.1, unit === 1 ? 0.1 : 0.03) * Math.max(Math.abs(one.value), Math.abs(other.value));
  return off <= near * 1.000001 && (off <= unit * 0.500001 || (unit === 1 && off < 0.999999));
}

// ---------------------------------------------------------------- code that fits the question

// What everybody calculates with: days, hours, angles, °F, ounces to a pound, feet to a mile, bytes and so on.
const USUAL = new Set([
  14, 15, 16, 24, 28, 29, 30, 31, 32, 52, 60, 64, 90, 128, 180, 256, 360, 365, 366, 512, 1024, 1440, 1609, 1760,
  3600, 5280, 10080, 60000, 86400, 604800, 3600000, 86400000, 299792458,
]);

// Parts of a whole, π, g, °F and K, and what an inch, a foot, a yard, a mile, an ounce, a pound, a stone, a gallon, a pint, a cup
// and so on are in metric units. Code has them rounded, the other way round, or a hundred or thousand times as large.
const FACTORS = [
  0.25, 0.5, 0.75, 1.5, 365.25, Math.PI, 9.80665, 1.8, 273.15, 2.54, 30.48, 91.44, 1.609344, 1.852, 28.3495231, 453.59237, 6.35029318,
  3.78541178, 4.54609, 568.26125, 473.176473, 236.588236, 29.5735296, 4.184,
].flatMap((factor) => [factor, 1 / factor]);
const SCALES = [1, 100, 1000, 1e6, 1e9].flatMap((scale) => [scale, 1 / scale]); // 15% is 0.15, and 2 million is 2,000,000.

// Words in quotation marks, and questions such as "How many r's are in strawberry?".
const QUOTED = /(?<![\p{L}\d])["“”„«»‘'`](?=\S)[^"“”«»’'`\n]{2,}["“”«»’'`](?!\p{L})/u;
const LETTERS = /(?<!\p{L})(\p{L}['’]s|letters?|vowels?|consonants?|buchstaben?|vokale?|lettres?|voyelles?|letras?|vocales|lettere|vocali|vogais|klinkers?)(?!\p{L})/iu;

/** Whether a question has something to calculate with: a number, words in quotation marks, or letters to count. */
export const hasInput = (question) => /\d/.test(question) || QUOTED.test(question) || LETTERS.test(question);

/**
 * True when code works with the numbers or words of a question and has no numbers of its own making. A model
 * that is asked to explain something makes up an example, and what comes out of that proves nothing. The
 * numbers of the `chat` before the question may be used as well.
 */
export function fitsQuestion(tree, question, chat = '') {
  const [asked, said] = [question, `${question}\n${chat}`].map(valuesIn);
  const nodes = [...nodesOf(tree)];
  const literals = (nodes) => nodes.filter(({ type }) => type === 'Literal' || type === 'TemplateElement').map(({ value }) => value?.cooked ?? value);
  const dates = nodes.filter(({ type, callee }) => type === 'NewExpression' && callee.name === 'Date').flatMap((node) => node.arguments); // Often today, to have a time of day.
  const leaps = nodes.filter(({ operator, right }) => operator === '%' && right.value === 400).map(({ right }) => right); // Leap years go by 400.
  const hasLetters = nodes.some(({ type, name }) => type === 'Identifier' && /charCode|codePoint/i.test(name)); // The numbers of 0 to z are 48 to 122.
  const isInvented = (value) => typeof value === 'number' && !isUsual(value) && !(hasLetters && value >= 48 && value <= 122) && !isPart(value, said);
  if (literals(nodes.filter((node) => !dates.includes(node) && !leaps.includes(node))).some(isInvented)) return false;
  if (asked.length && asked.every((number) => number >= 1900 && number < 2100)) return true; // February 2025 has 28 days, so code for that can do without the 2025.
  const words = squeeze(question);
  return literals(nodes).some((value) => (typeof value === 'number'
    ? value !== 0 && isPart(value, asked)
    : typeof value === 'string' && (valuesIn(value).some((one) => asked.includes(one)) || (squeeze(value).length > 2 && words.includes(squeeze(value))))));
}

const isUsual = (number) => (Number.isInteger(number) && number <= 12) || USUAL.has(number) || /^(10+|0\.0*1)$/.test(number)
  || Math.abs(number - new Date().getFullYear()) <= 5 || (!Number.isInteger(number) && isMade(number, FACTORS, 0.5));

/**
 * True for one of the numbers in `known`, and for what follows from it: 15% less is 0.85 times as much, and
 * the search for the next prime after 113 starts at 114.
 */
const isPart = (number, known) => isMade(number, known) || (number < 2 && isMade(Math.abs(1 - number), known.map((one) => one / 100)))
  || known.some((one) => Number.isInteger(one) && Math.abs(one - number) === 1);

/** True when a number is one of `known`, or a hundred, a thousand or a million times as much or as little. It may be `off` by so much of its last digit. */
const isMade = (number, known, off = 0.001) => {
  const unit = 10 ** -(String(number).split('.')[1]?.length ?? 0);
  return known.some((one) => SCALES.some((scale) => Math.abs(one * scale - number) <= off * unit + number * 1e-9));
};

const squeeze = (text) => text.toLowerCase().replace(/\s/g, '');

/** All that the numbers of a text can be: 19:40 has 19 and 40 in it, and 1.234 may be 1234. */
const valuesIn = (text) => [...numbers(plain(text)), ...pieces(plain(text))].flatMap((number) => [number, ...number.split('.')]).filter(Boolean).map(Number);

// ---------------------------------------------------------------- reading a text

/** Writes numbers in one way: 2⅔ and $2\frac{2}{3}$ become 2.666…, 1{,}250 becomes 1,250, and 2h15 becomes 2:15. */
function plain(text) {
  return text
    .replace(/T00:00:00(\.0+)?Z?/g, '') // Code prints this after a day.
    .replace(/(?<=-\d\d)T(\d\d:\d\d)(:\d\d)?(\.\d+)?Z?/g, ' $1')
    .replace(/\\[dt]?frac\s*\{(\d+)\}\s*\{(\d+)\}/g, ' $1/$2')
    .replace(/[¼-¾⅐-⅞]/g, (sign) => ` ${sign.normalize('NFKC').replace('⁄', '/')}`)
    .replace(/(?<=\d)(\{,\}|\\[,;:! ])\s*(?=\d)/g, (sign) => (sign === '{,}' ? ',' : ' '))
    .replace(/(?<![\d/.,])(\d+)\s+(\d\d?)\/(\d\d?)(?![\d/])/g, (all, whole, a, b) => (Number(a) < Number(b) ? String(Number(whole) + a / b) : all))
    .replace(/(?<=\d) and (a half|a quarter|three quarters)\b/gi, (all, part) => ({ 'a half': '.5', 'a quarter': '.25' })[part.toLowerCase()] ?? '.75')
    .replace(/(?<!\d)(\d\d?)\s?h\s?([0-5]\d)(?!\d|\s*\p{L})/gu, '$1:$2');
}

const withoutCode = (text) => text.replace(/```[\s\S]*?(```|$)/g, '');
const withoutListNumbers = (text) => text.replace(/^[^\S\n]*(#+[^\S\n]*)?\d+[.)]\s/gm, '');
const proseOf = (answer) => plain(withoutListNumbers(withoutCode(answer)));

/** Writes small numbers in digits: "three" becomes 3. Those in "twenty-three", "treinta y tres" and "three hundred" are part of another number. */
const inDigits = (text) => text.replace(/(?<![\p{L}\d-]|(?:ty|\d|\b(?:y|e|et|und|en)) )\p{L}+(?![\p{L}\d-]| (?:hundred|thousand|million|hundert|tausend|cents?|mille|mila|mil|honderd|duizend)\b)/gu, (word) => SPELLED.get(word.toLowerCase()) ?? word);
const withoutTimes = (text) => text.replace(TIME, ' ');
const without = (known, list) => {
  const values = new Set(known.map(Number));
  return list.filter((one) => !values.has(Number(one)));
};

/** The days of the week in a text as "day 5", also in "Fri Feb 14 2025". Days that come back, as in "on Fridays", do not count. */
function weekdays(text) {
  const words = [...text.matchAll(/\p{L}+(-feira)?/gu)].map(([word]) => DAYS.get(word.toLowerCase()));
  const short = [...text.matchAll(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat)(?=,? ([A-Z][a-z]{2} \d|\d\d? [A-Z][a-z]{2}\b))/g)].map(([day]) => [...DAYS.keys()].findIndex((name) => name.startsWith(day.toLowerCase())));
  return [...words, ...short].filter((day) => day !== undefined).map((day) => `day ${day}`);
}

// 2025-02-13, 13.02.2025, 2/13/2025 or 13-2-2025, 13 February 2025, and February 13th, 2025.
const DATES = [
  [/(?<!\d)(\d{4})-(\d\d?)-(\d\d?)(?!\d)/g, (year, month, day) => [[year, month - 1, day]]],
  [/(?<![\d.])(\d\d?)\.\s?(\d\d?)\.\s?(\d{4})(?!\d)/g, (day, month, year) => [[year, month - 1, day]]],
  [/(?<![\d/-])(\d\d?)[/-](\d\d?)[/-](\d{4})(?![\d/-])/g, (a, b, year) => [[year, a - 1, b], [year, b - 1, a]]],
  [/(?<!\d)(\d\d?)(?:st|nd|rd|th|er|º|\.)?\s+(?:of\s+|de\s+)?(\p{L}{3,})\b\.?(?:,?\s+(?:de\s+)?(\d{4})(?!\d))?/gu, (day, name, year) => [[year, MONTHS.get(name.toLowerCase()), day]]],
  [/(?<!\p{L})(\p{L}{3,})\.?\s+(\d\d?)(?:st|nd|rd|th)?(?![\d:]|[.,]\d)(?:,?\s+(\d{4})(?!\d))?/gu, (name, day, year) => [[year, MONTHS.get(name.toLowerCase()), day]]],
];

/** The dates in a text as "2025-1-13", or as "-1-13" when there is no year. The months count from 0. */
function dates(text) {
  const found = [];
  readDates(text, found);
  return found;
}

const withoutDates = (text) => readDates(text, []);

/** Leaves only the day of the dates that are in a month named in the question, unless the question has the same date. */
function withDaysOnly(text, asked) {
  const months = [...asked.matchAll(/\p{L}{3,}/gu)].map(([word]) => MONTHS.get(word.toLowerCase()));
  const known = dates(asked);
  return readDates(text, [], (all, [, month, day]) => (months.includes(month) && !dates(all).some((date) => known.some((one) => isSameName(one, date))) ? ` ${Number(day)} ` : all));
}

/** Puts the dates in a text into `found`, and something else in their place. */
function readDates(text, found, replace = () => ' ') {
  return DATES.reduce((rest, [pattern, read]) => rest.replace(pattern, (all, ...match) => {
    const dates = read(...match.slice(0, 3)).filter(([, month, day]) => month >= 0 && month < 12 && day >= 1 && day <= 31);
    found.push(...dates.map(([year = '', month, day]) => `${year}-${month}-${Number(day)}`));
    return dates.length ? replace(all, dates[0]) : all;
  }), text);
}

/** The times of day in a text as "3:15". 15:15 and 3:15 are the same here, because "pm" is often left out. */
const times = (text) => [...text.matchAll(TIME)].map(([, hour, minute = '00']) => `${hour % 12}:${minute}`);

/** The numbers in a text as JavaScript would write them, but with the zeros at the end: "1,250.00" becomes "1250.00". */
const numbers = (text) => [...text.matchAll(NUMBER)].map(([, whole, part]) => whole.replace(/\D/g, '') + (part ? `.${part}` : ''));
const pieces = (text) => text.match(/\d+(?:\.\d+)?/g) ?? [];

/** The digits that matter: "1250" and "0.0125" both give "125". */
const short = (number) => number.replace(/\D/g, '').replace(/^0+|0+$/g, '');

/** The lengths of time in a text, such as "2 hours and 15 minutes". Those with months and days are mixed: they have no exact number. */
function durations(text) {
  const found = [];
  for (const { 0: all, 1: amount, 2: word, index } of text.matchAll(/(?<!\d[.,]*)(\d[\d.,]*(?<=\d))[\s-]*(\p{L}+)\.?/gu)) {
    const [kind, size] = UNITS.find(([,, name]) => name.test(word)) ?? [];
    if (!kind) continue;
    const [[, whole, part]] = amount.matchAll(NUMBER);
    const { value, unit } = measure(whole, part);
    const last = found.at(-1);
    const goesOn = last && /^[\s,]*((and|und|et|y|e|en|&)\s+)?((about|around|etwa)\s+)?$/i.test(text.slice(last.end, index));
    if (goesOn) last.mixed ||= last.kind !== kind;
    if (!goesOn || last.kind !== kind) found.push({ kind, value: 0, written: [], mixed: Boolean(goesOn), start: index });
    const now = found.at(-1);
    now.written.push(value);
    Object.assign(now, { value: now.value + value * size, unit: unit * size, size, end: index + all.length });
  }
  return found.map((one) => ({ ...one, means: lengths(one.kind, one.value, one.unit, one.size) }));
}

/** A length of time in all the units of its kind. In others than its `own` one, only little can be rounded. */
const lengths = (kind, value, unit, own) => UNITS.filter(([of]) => of === kind)
  .map(([, size]) => ({ value: value / size, unit: unit / size, near: size === own ? 0.1 : 0.02 }));
