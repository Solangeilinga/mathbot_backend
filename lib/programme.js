// lib/programme.js — Programme officiel de mathématiques du BEPC (Burkina Faso)
//
// Source : curricula de mathématiques de la 4e et de la 3e (MENAPLN, fasoeducation.bf),
// et sujets BEPC réels 2013, 2021, 2022, 2023, 2025. Sert à cadrer le tuteur :
// sans cette liste, il ne connaît que le nom du chapitre et dérive vers des
// notions de lycée (ex. combinatoire dans un exercice de probabilités).

const PROGRAMME = {
  Algèbre: [
    "Nombres réels : intervalles de ℝ (notation, représentation), encadrement d'une somme ou d'un produit de réels positifs, valeur absolue et distance de deux réels",
    "Racine carrée d'un réel positif : produit, quotient, comparaison, calcul sur les radicaux, expression conjuguée (rendre rationnel un dénominateur), équation x² = k",
    "Monômes et polynômes : somme, développement, produit, factorisation, identités remarquables",
    "Équations et inéquations du premier degré dans ℝ, problèmes qui s'y ramènent",
    "Équations et systèmes de deux équations du premier degré dans ℝ×ℝ (identification, substitution, combinaison linéaire, méthode graphique)",
    "Inéquations et systèmes d'inéquations du premier degré dans ℝ×ℝ (méthode graphique)",
  ],
  Fonctions: [
    "Applications linéaires : définition, variation, représentation graphique",
    "Applications affines (dont affines par intervalles) : définition, variation, représentation graphique, problèmes modélisés",
    "Fonctions rationnelles : définition, ensemble de définition, simplification",
    "Équations de droite dans un repère orthonormé : vecteur directeur, coefficient directeur, détermination, construction, appartenance d'un point, parallélisme, orthogonalité",
  ],
  Géométrie: [
    "Vecteurs du plan : produit d'un vecteur par un réel, coordonnées dans un repère cartésien, somme, colinéarité (alignement de points, parallélisme)",
    "Repère orthonormé : distance de deux points, orthogonalité de deux vecteurs",
    "Projection : rapport de projection (parallèle, orthogonale) et propriétés",
    "Triangle rectangle : relations métriques, théorème de Pythagore et sa réciproque (carré, triangle équilatéral, distance d'un point à une droite)",
    "Théorème de Thalès et sa réciproque",
    "Angles inscrits et angles au centre associés",
    "Positions relatives d'une droite et d'un cercle, tangente en un point",
    "Isométries du plan : symétrie centrale, symétrie orthogonale, translation",
    "Solides usuels (cube, pyramide, cône, cylindre) : sections par un plan parallèle à la base, calculs avec Pythagore et Thalès",
  ],
  Trigonométrie: [
    "Sinus, cosinus et tangente d'un angle aigu dans un triangle rectangle, valeurs remarquables",
    "Relations entre sinus, cosinus et tangente d'un angle aigu (cos² + sin² = 1, tan = sin/cos)",
    "Calcul d'une longueur ou d'un angle dans un triangle rectangle",
  ],
  Statistiques: [
    "Regroupement des données en classes, tableaux d'effectifs",
    "Effectifs et fréquences cumulés",
    "Moyenne, mode (classe modale)",
    "Représentations : diagramme en bâtons, diagramme circulaire, histogramme",
  ],
};

const HORS_PROGRAMME =
  "probabilités, dénombrement et combinatoire (combinaisons, arrangements), médiane et quartiles, dérivées, limites, logarithmes, exponentielles, suites, radians, nombres complexes";

/**
 * Bloc de prompt qui cadre le tuteur sur le programme officiel. Sans chapitre
 * connu (analyse d'un exercice libre), seules les règles générales sont données.
 */
function buildProgrammeSection(chapitre) {
  const notions = PROGRAMME[chapitre];
  const liste = notions
    ? `\nNotions du chapitre "${chapitre}" au programme :\n${notions.map((n) => `• ${n}`).join("\n")}`
    : "";

  return `
━━━ PROGRAMME OFFICIEL DU BEPC (BURKINA FASO) ━━━
Niveau : classes de 4e et de 3e. Reste STRICTEMENT dans ce programme.${liste}
• Hors programme, à ne jamais utiliser ni proposer : ${HORS_PROGRAMME}
• Calculatrice non autorisée à l'examen : propose des calculs faisables à la main (nombres simples, résultats exacts avec √ et fractions)
• Utilise le vocabulaire du programme : application linéaire/affine, repère orthonormé, rapport de projection, vecteur directeur, coefficient directeur, polynôme, ℝ×ℝ
• Si l'élève demande une notion hors programme, dis-lui gentiment qu'elle n'est pas au programme du BEPC et ramène-le vers une notion au programme
`;
}

module.exports = { PROGRAMME, HORS_PROGRAMME, buildProgrammeSection };
