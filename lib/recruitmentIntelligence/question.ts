const botMention = /(?<![\p{L}\p{N}_])@Aasthix[ \t]*AI\b/iu;

export function stripBotMention(text: string) {
  return text.replace(botMention, "").replace(/^[,\s]+/, "").trim();
}

export function candidateStatusTerm(text: string) {
  const question = stripBotMention(text).replace(/\s*[?!.]+$/, "");
  const match = /^(?:(?:what(?: is|['’]s) (?:the )?)?(?:candidate )?status (?:of|for)|(?:any|what(?: is|['’]s) the latest) update on|where is) (.+?)(?: in the (?:recruitment )?pipeline)?$/iu.exec(question);
  const term = match?.[1].trim().replace(/^candidate\s+/i, "").replace(/\s+/g, " ");
  if (!term || term.length > 100) return null;
  if (/^(?:ATS\s*#?\s*\d{1,14}|Sheet\s*#\s*[\p{L}\p{N}_-]{1,30})$/iu.test(term)) return term;
  if (!/^[\p{L}\p{M}][\p{L}\p{M}.'’\-]*(?: [\p{L}\p{M}][\p{L}\p{M}.'’\-]*){1,5}$/u.test(term) ||
      /\b(?:all|our|the|today|this|last|candidates|submissions|recruitment|interviews|reports|feedback|offers|pending|joinings|clients|jobs|pipeline|team)\b/iu.test(term)) return null;
  return term;
}

export function isBotMention(text: string) {
  return botMention.test(text);
}
