#!/usr/bin/env node
// Herramienta de respaldos de ATTENDVO (linea de comandos). Usa DATABASE_URL y BACKUP_KEY del entorno.
//
//   node scripts/respaldo.js nueva-clave                 genera una BACKUP_KEY nueva (guardala fuera de Render)
//   node scripts/respaldo.js crear   archivo.atbk        respalda la base completa en un archivo cifrado
//   node scripts/respaldo.js revisar archivo.atbk        abre el archivo y muestra que contiene (no toca la base)
//   node scripts/respaldo.js restaurar archivo.atbk      restaura sobre una base nueva y VACIA
//   node scripts/respaldo.js descifrar archivo.atbk > datos.ndjson   (para inspeccionar; contiene datos de menores)
//
// La clave tambien se puede pasar con --clave=<base64>.
require('dotenv').config();
const fs = require('fs');
const B = require('../src/lib/backup');

const [cmd, file] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const flag = (n) => (process.argv.find(a => a.startsWith(`--${n}=`)) || '').split('=').slice(1).join('=');
const key = () => B.parseKey(flag('clave')) || B.envKey();
const summary = (tables) => tables.map(t => `  ${t.name.padEnd(24)} ${t.count}`).join('\n');

(async () => {
  switch (cmd) {
    case 'nueva-clave':
      console.log(B.newKey());
      break;
    case 'crear': {
      if (!file) throw new Error('Falta el nombre del archivo.');
      const { file: out, meta } = await B.createBackup({ key: key() });
      fs.writeFileSync(file, out);
      console.log(`Respaldo creado: ${file} (${(out.length / 1024).toFixed(1)} KB, clave ${meta.keyId})\n${summary(meta.tables)}`);
      break;
    }
    case 'revisar': {
      const { meta } = B.readBackup(fs.readFileSync(file), key());
      console.log(`Respaldo valido del ${meta.createdAt} (clave ${meta.keyId})\n${summary(meta.tables)}`);
      break;
    }
    case 'restaurar': {
      const r = await B.restoreBackup(fs.readFileSync(file), { key: key() });
      console.log(`Restaurado correctamente el respaldo del ${r.meta.createdAt}\n${summary(r.meta.tables)}`);
      break;
    }
    case 'descifrar': {
      const zlib = require('zlib');
      process.stdout.write(zlib.gunzipSync(B.decrypt(fs.readFileSync(file), key())));
      break;
    }
    default:
      console.log('Uso: node scripts/respaldo.js <nueva-clave|crear|revisar|restaurar|descifrar> [archivo] [--clave=...]');
      process.exitCode = 1;
  }
})().catch((e) => { console.error(`Error: ${e.message}`); process.exitCode = 1; });
