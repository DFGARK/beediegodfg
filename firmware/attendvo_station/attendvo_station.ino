/*
 * ATTENDVO - Estacion RFID para Beehive International School
 * Hardware: ESP32 NodeMCU-32S + PN532 (SPI) + LCD 20x4 I2C (0x27) + BSS138 + buzzer activo.
 * Mismo firmware para las 3 estaciones: solo cambia config.h (ver README).
 *
 * Flujo: tarjeta -> UID normalizado -> eventId unico -> POST /attendance/register -> pantalla/buzzer
 *        segun la respuesta del servidor. Si no hay Internet o el servidor falla temporalmente, el evento
 *        se guarda en LittleFS y se sincroniza solo despues (sin duplicar: el servidor reconoce el eventId).
 */
#include <Preferences.h>
#include <WiFi.h>
#include "config.h"
#include "pins.h"
#include "Rfid.h"
#include "Display.h"
#include "Buzzer.h"
#include "Queue.h"
#include "Api.h"

static const uint32_t REARM_MS = 1000;        // una tarjeta que sigue sobre el lector no se registra otra vez
static const uint32_t HOLD_MS = 2500;         // tiempo que se deja un resultado en pantalla (una tarjeta nueva lo reemplaza al instante)
static const uint32_t HB_NORMAL_MS = 10000;
static const uint32_t HB_LINK_MS = 2000;      // en modo vinculacion el lector consulta mas seguido
static const int      SYNC_BATCH = 5;

static Preferences prefs;
static uint32_t bootCount = 0, seqNo = 0;
static String lastUid;
static uint32_t lastReadMs = 0, lastCardMs = 0, holdUntil = 0, lastHb = 0, lastHealth = 0;
static uint32_t nextSync = 0, syncFails = 0, lastLatency = 0;
static bool linkMode = false, syncedFlag = false, rfidErrShown = false;
static String linkUid, announced, lastError;

// ---------- Pantallas ----------
static void idleScreen() {
  if (Rfid::state() != Rfid::READY) { Display::show("      ATTENDVO", "ERROR LECTOR RFID", "Reiniciando...", "Avise a TI"); return; }
  if (linkMode) {
    if (linkUid.length()) Display::show("TARJETA DETECTADA", "UID: " + linkUid, "Confirme en la web", "");
    else Display::show("VINCULACION RFID", "Acerque la tarjeta", "Esperando...", "");
    return;
  }
  uint32_t pend = Queue::count();
  String l3 = pend ? ("Pendientes: " + String(pend)) : "Bienvenido";
  if (!Api::wifiUp()) Display::show("ATTENDVO", "SIN CONEXION", "Escanee su carnet", l3);
  else Display::show("ATTENDVO", "Sistema en linea", "Escanee su carnet", l3);
}
static void hold(const String& a, const String& b = "", const String& c = "", const String& d = "") {
  Display::show(a, b, c, d);
  holdUntil = millis() + HOLD_MS;
}
static String shownName(const String& n) {
#if SHOW_STUDENT_NAME
  return n;
#else
  (void)n; return "";
#endif
}

static void showResult(const Api::Result& r) {
  const String& s = r.result;
  if (s == "attendance_registered") { hold("ASISTENCIA GUARDADA", "Bienvenido/a", shownName(r.name), "Registro correcto"); Buzzer::ok(); }
  else if (s == "late_arrival")     { hold("LLEGADA TARDE", "Registro guardado", shownName(r.name)); Buzzer::late(); }
  else if (s == "attendance_duplicate") { hold("ASISTENCIA PREVIA", "Ya fue registrado", "Puede continuar"); Buzzer::duplicate(); }
  else if (s == "non_school_day")   { hold("ATTENDVO", "DIA NO ESCOLAR", "No requiere registro"); Buzzer::duplicate(); }
  else if (s == "unknown_card")     { hold("TARJETA DESCONOCIDA", "No esta registrada", "Ir a coordinacion"); Buzzer::unknown(); }
  else if (s == "card_blocked")     { hold("TARJETA BLOQUEADA", "Acceso restringido", "Ir a coordinacion"); Buzzer::unknown(); }
  else if (s == "inactive_student") { hold("TARJETA NO VALIDA", "Acceso restringido", "Ir a coordinacion"); Buzzer::unknown(); }
  else if (s == "link_detected")    { linkMode = true; linkUid = r.uid; idleScreen(); Buzzer::duplicate(); }
  else if (s == "time_review")      { hold("REGISTRO RECIBIDO", "Pendiente de revision"); Buzzer::duplicate(); }
  else                              { hold("ERROR", "Respuesta no valida", "Avise a TI"); Buzzer::error(); lastError = "resultado:" + s; }
}

// ---------- Tarjeta ----------
static void handleCard(const String& uid) {
  QEvent ev;
  ev.eventId = String(STATION_ID) + "-" + String(bootCount) + "-" + String(seqNo++);
  ev.uid = uid;
  bool good = Api::timeReliable();
  ev.epoch = good ? Api::epoch() : 0;           // sin hora confiable NO se inventa hora de ingreso
  ev.quality = good ? "NTP" : "UNSYNCED";
  Serial.printf("[SCAN] %s (%s)\n", uid.c_str(), ev.eventId.c_str());

  Api::Result r = Api::scan(ev, false);
  lastLatency = r.ms;
  Serial.printf("[API] %s http=%d result=%s %ums\n", Api::kindName(r.kind), r.http, r.result.c_str(), r.ms);

  if (r.kind == Api::R_OK) { showResult(r); return; }
  lastError = String(Api::kindName(r.kind)) + ":" + String(r.http);

  if (linkMode) { hold("ERROR", "No se pudo leer", "Intente de nuevo"); Buzzer::error(); return; }   // la vinculacion no se encola

  // Error temporal o falta de conexion: guardar en local (y SOLO decirlo si de verdad se guardo).
  if (!Queue::push(ev)) { hold("MEMORIA LLENA", "NO SE GUARDO", "Avise a TI"); Buzzer::error(); return; }
  switch (r.kind) {
    case Api::R_NO_WIFI: case Api::R_DOWN: case Api::R_TIMEOUT:
      hold("SIN CONEXION", "Guardado en local", "Pend. sincronizar"); Buzzer::offlineSaved(); break;
    case Api::R_DNS: case Api::R_TLS:
      hold("ERROR DE CONEXION", "Guardado en local", "Pend. sincronizar"); Buzzer::offlineSaved(); break;
    case Api::R_AUTH:
      hold("ERROR DE ESTACION", "Registro pendiente", "Avise a TI"); Buzzer::error(); break;
    default:
      hold("ERROR DEL SERVIDOR", "Registro pendiente", "Reintentando..."); Buzzer::offlineSaved(); break;
  }
}

// ---------- Sincronizacion de la cola ----------
static void trySync() {
  if (!Api::wifiUp() || Queue::count() == 0 || millis() < nextSync || linkMode) return;
  QEvent batch[SYNC_BATCH];
  int n = Queue::peek(batch, SYNC_BATCH);
  int done = 0; bool stop = false;
  for (int i = 0; i < n && !stop; i++) {
    Api::Result r = Api::scan(batch[i], true);
    if (r.kind == Api::R_OK) {
      // El servidor ya decidio. Lo que no es asistencia aceptada queda en el registro de incidencias.
      bool accepted = (r.result == "attendance_registered" || r.result == "late_arrival" || r.result == "attendance_duplicate" ||
                       r.result == "non_school_day" || r.result == "time_review");
      if (!accepted) Queue::incident(batch[i].eventId + "," + batch[i].uid + "," + r.result);
      done++;
    } else { stop = true; lastError = String("sync:") + Api::kindName(r.kind) + ":" + String(r.http); }
  }
  if (done > 0 || stop) {
    if (!Queue::drop(done, stop)) { lastError = "cola:no se pudo actualizar"; stop = true; }
  }
  if (stop) { syncFails++; nextSync = millis() + (syncFails >= 4 ? 60000UL : (5000UL << syncFails)); }
  else { syncFails = 0; nextSync = millis() + 300; if (done > 0) syncedFlag = true; }
}

// ---------- Heartbeat y orden de vinculacion ----------
static void doHeartbeat() {
  Api::Linking l;
  if (!Api::heartbeat(l, Queue::count(), syncedFlag, lastError, lastLatency)) { return; }
  syncedFlag = false; lastError = "";
  if (l.present && (l.state == "ACTIVE" || l.state == "DETECTED")) {
    linkMode = true; linkUid = (l.state == "DETECTED") ? l.uid : "";
    String key = l.sessionId + ":" + l.name;
    if (l.mode == "CONTINUOUS" && l.name.length() && announced != key) { announced = key; hold("TARJETA VINCULADA", l.name, "Siguiente tarjeta"); Buzzer::linked(); }
  } else {
    if (l.present && l.state == "CONFIRMED" && announced != l.sessionId + ":done") {
      announced = l.sessionId + ":done"; hold("TARJETA VINCULADA", l.name, "Registro correcto"); Buzzer::linked();
    }
    linkMode = false; linkUid = "";
  }
}

static void printStatus() {
  Serial.printf("[ESTADO] estacion=%s fw=%s wifi=%d rssi=%d hora=%s pendientes=%u incidencias=%u rfid=%d errRfid=%u modoVinc=%d heap=%u\n",
    STATION_ID, FIRMWARE_VERSION, Api::wifiUp(), Api::rssi(), Api::timeReliable() ? "NTP" : "SIN_HORA", Queue::count(), Queue::incidentCount(),
    (int)Rfid::state(), Rfid::errorCount(), linkMode, ESP.getFreeHeap());
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== ATTENDVO estacion " STATION_ID " fw " FIRMWARE_VERSION " ===");

  Rfid::begin();                       // PN532 primero, antes de pantalla/WiFi/buzzer
  Buzzer::begin();
  bool lcdOk = Display::begin();
  if (!lcdOk) Serial.println("[LCD] sin pantalla: el sistema sigue funcionando con buzzer y serial");
  Display::show("      ATTENDVO", "Beehive School", "Iniciando sistema", "Espere...");

  Queue::begin();
  prefs.begin("attendvo", false);
  bootCount = prefs.getUInt("boot", 0) + 1;     // eventId unico aunque el contador en RAM se reinicie
  prefs.putUInt("boot", bootCount);
  prefs.end();

  Display::show("      ATTENDVO", "Conectando WiFi", "Espere...", "");
  if (Api::connectWifi(15000)) { Serial.printf("[WIFI] OK %s rssi=%d\n", WiFi.localIP().toString().c_str(), Api::rssi()); Api::startTime(); }
  else Serial.println("[WIFI] sin conexion (se reintenta en segundo plano)");
  Buzzer::startup();
  idleScreen();
}

void loop() {
  uint32_t now = millis();
  Buzzer::update();
  Api::keepWifi();
  if (Api::wifiUp()) Api::startTime();

  if (Serial.available()) { char c = Serial.read(); if (c == 'S' || c == 's') printStatus(); }

  // 1) Lectura de tarjeta (prioridad maxima, timeout corto)
  String uid = Rfid::poll(50);
  if (uid.length()) {
    bool same = (uid == lastUid) && (now - lastReadMs < REARM_MS);
    lastReadMs = now;                              // mientras siga sobre el lector se renueva
    if (!same) { lastUid = uid; lastCardMs = now; handleCard(uid); }
    return;
  }
  if (lastUid.length() && now - lastReadMs >= REARM_MS) lastUid = "";   // la tarjeta se retiro

  bool quiet = now - lastCardMs > 1500;

  // 2) Salud del PN532 (solo en reposo)
  if (quiet && now - lastHealth > 30000) {
    lastHealth = now;
    bool ok = Rfid::healthCheck();
    if (!ok && !rfidErrShown) { rfidErrShown = true; lastError = "pn532"; Buzzer::error(); }
    if (ok) rfidErrShown = false;
  }

  // 3) Heartbeat / orden de vinculacion
  if (quiet && now - lastHb > (linkMode ? HB_LINK_MS : HB_NORMAL_MS)) { lastHb = now; doHeartbeat(); }

  // 4) Sincronizacion de pendientes
  if (quiet) trySync();

  // 5) Pantalla en reposo
  if (now > holdUntil) idleScreen();
}
