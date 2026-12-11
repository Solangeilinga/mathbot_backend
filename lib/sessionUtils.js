function extractSessionYear(value) {
  const years = String(value || "").match(/(?:19|20)[0-9]{2}/g) || [];
  return years.reduce((latest, year) => Math.max(latest, Number(year)), 0);
}

function sortSessionsNewestFirst(sessions) {
  return [...sessions].sort((a, b) =>
    extractSessionYear(b) - extractSessionYear(a) || String(b).localeCompare(String(a))
  );
}

module.exports = { extractSessionYear, sortSessionsNewestFirst };
