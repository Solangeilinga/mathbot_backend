function parseGrade(correction) {
  if (typeof correction !== "string") return null;
  // La consigne du correcteur impose explicitement "Note : X/20".
  const match = correction.match(/(?:note(?:\s+obtenue)?)\s*[:：]?\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*\/\s*20/i)
    || correction.match(/\b(\d{1,2}(?:[.,]\d{1,2})?)\s*\/\s*20\b/i);
  if (!match) return null;
  // Le signe négatif ne doit jamais être consommé comme simple séparateur.
  if (match.index > 0 && correction[match.index - 1] === "-") return null;
  const note = Number(match[1].replace(",", "."));
  if (!Number.isFinite(note) || note < 0 || note > 20) return null;
  return { note, percentage: Math.round((note / 20) * 100) };
}

module.exports = { parseGrade };
