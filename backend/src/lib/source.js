// Origen de una asistencia. Las filas anteriores no tienen `source`: se deduce de isManual.
const sourceOf = (a) => (a && (a.source || (a.isManual ? 'MANUAL' : 'RFID'))) || null;
const SOURCE_LABEL = { RFID: 'RFID', MANUAL: 'Manual', BULK: 'Masivo', IMPORT: 'Importacion', CORRECTION: 'Correccion autorizada' };
module.exports = { sourceOf, SOURCE_LABEL };
