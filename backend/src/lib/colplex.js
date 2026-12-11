// Formato del Excel que exporta Colplex ("InformacionEstudiantes_..."):
//   #  |  Estudiante ("APELLIDOS, NOMBRES")  |  Grado ("SEPTIMO HIGH SCHOOL A")  |  Usuario Colplex ("BES4408")
// Aqui se traduce a lo que usa ATTENDVO: apellidos y nombres en formato normal, grado + seccion.

const strip = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const ORDINAL = {
  PRIMERO: '1ro', SEGUNDO: '2do', TERCERO: '3ro', CUARTO: '4to', QUINTO: '5to', SEXTO: '6to',
  SEPTIMO: '7mo', OCTAVO: '8vo', NOVENO: '9no', DECIMO: '10mo', UNDECIMO: '11mo', DUODECIMO: '12mo',
};

/**
 * Regla del colegio: HS = seccion A y BYS = seccion B.
 * "CUARTO B"              -> { grade: '4to Primaria', section: 'B' }
 * "SEPTIMO HIGH SCHOOL A" -> { grade: '7mo', section: 'A' }
 * "SEPTIMO BYS B"         -> { grade: '7mo', section: 'B' }
 * "DECIMO HS CCLL A"      -> { grade: '10mo', section: 'A CCLL' }
 * "UNDECIMO BYS COMPU"    -> { grade: '11mo', section: 'B Computación' }
 * Si no reconoce el grado, devuelve el texto tal cual y la letra final (o 'A') como seccion.
 */
function parseGradeText(text) {
  const raw = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!raw) return { grade: '', section: '' };
  const words = strip(raw).toUpperCase().replace(/HIGH SCHOOL/g, 'HS').split(' ');
  const letter = words.length > 1 && /^[A-Z]$/.test(words[words.length - 1]) ? words[words.length - 1] : null;
  const level = ORDINAL[words[0]];
  if (!level) {
    const base = letter ? raw.split(' ').slice(0, -1).join(' ') : raw;
    return { grade: base, section: letter || 'A' };
  }
  const rest = words.slice(1);
  const n = parseInt(level, 10);
  const program = rest.includes('HS') ? 'HS' : rest.includes('BYS') ? 'BYS' : null;
  const track = rest.includes('CCLL') ? 'CCLL' : rest.some(w => w.startsWith('COMPU')) ? 'Computación' : null;
  const sectionLetter = program === 'HS' ? 'A' : program === 'BYS' ? 'B' : (letter || 'A');
  if (!program && !track && n <= 6) return { grade: `${level} Primaria`, section: sectionLetter };
  const extra = rest.filter(w => w !== letter && w !== 'HS' && w !== 'BYS' && w !== 'CCLL' && !w.startsWith('COMPU'));
  const grade = [level, ...extra.map(w => w.charAt(0) + w.slice(1).toLowerCase())].join(' ');
  return { grade, section: track ? `${sectionLetter} ${track}` : sectionLetter };
}

// Palabras que van en minuscula dentro de un nombre (salvo al inicio).
const PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'di', 'do', 'dos', 'van', 'von', 'der', 'le']);
/** "BARRIOS DEL VALLE" -> "Barrios del Valle"; "WEI-NING" -> "Wei-Ning".
 *  Si ya viene escrito a mano (con minusculas) se respeta, solo se pone mayuscula inicial: "de León Solé" -> "De León Solé". */
function titleCaseName(s) {
  const t = String(s ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return t;
  if (t !== t.toUpperCase()) return t.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  return t.toLowerCase().split(' ').map((w, i) => {
    if (i > 0 && PARTICLES.has(w)) return w;
    return w.replace(/(^|[-'’])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
  }).join(' ');
}

/** "BARRIOS DEL VALLE, HEYSSELL VICTORIA" -> { lastName: 'Barrios del Valle', firstName: 'Heyssell Victoria' } */
function splitFullName(s) {
  const t = String(s ?? '').trim();
  const i = t.indexOf(',');
  if (i < 0) return { lastName: '', firstName: titleCaseName(t) };
  return { lastName: titleCaseName(t.slice(0, i)), firstName: titleCaseName(t.slice(i + 1)) };
}

module.exports = { parseGradeText, titleCaseName, splitFullName };
