function hasSubstantiveExamAnswers(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .some((line) => {
      const answer = line.replace(/^Question\s+[^:]+:\s*/i, "").trim();
      return answer.length > 0 &&
        !/^(?:Non répondue\.?|Aucune réponse fournie\.?)$/i.test(answer);
    });
}

module.exports = { hasSubstantiveExamAnswers };
