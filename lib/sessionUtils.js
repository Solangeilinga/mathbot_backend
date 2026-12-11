function extractSessionYear(value) {
  const match = String(value || "").match(/(?:19|20)[0-9]{2}/);
  return match ? Number(match[0]) : 0;
}

function sortSessionsNewestFirst(sessions) {
  return [...sessions].sort((a, b) =>
    extractSessionYear(b) - extractSessionYear(a) || String(b).localeCompare(String(a))
  );
}

module.exports = { extractSessionYear, sortSessionsNewestFirst };
