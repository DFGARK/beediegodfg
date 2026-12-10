// ============================================================
//  ATTENDVO - Estacion RFID  (version 16x2, basada en tu codigo anterior)
//  Beehive International School
// ============================================================
//  HARDWARE (igual que tu codigo anterior):
//    RC522:    SS=21, RST=22, SCK=18, MOSI=23, MISO=19, 3.3V, GND
//    LCD I2C:  SDA=25, SCL=26, addr=0x27, 5V, GND  (16x2)
//    LED Rojo: GPIO 27 (+ resistencia 220 ohm -> GND)
//    LED Azul: GPIO 33 (+ resistencia 220 ohm -> GND)
//    Buzzer:   GPIO 32 -> GND
// ============================================================
//  LIBRERIAS (Library Manager):
//    - MFRC522 by miguelbalboa
//    - ArduinoJson by Benoit Blanchon (v6.x)
//    - LiquidCrystal_I2C by Frank de Brabander
//    - WiFiManager by tzapu (v2.x)
// ============================================================
//  QUE CAMBIA RESPECTO AL ANTERIOR:
//    - Cada escaneo lleva un eventId: si falla la red y se reintenta,
//      el servidor NO duplica la asistencia.
//    - La cola offline ahora se sincroniza de verdad (antes llamaba a
//      /attendance/sync-offline, que no existe en el servidor).
//    - Manda la hora NTP del evento (para que lo guardado offline
//      conserve su hora real).
//    - Heartbeat cada 20 s (la web marca "conectado" si vio la estacion
//      hace menos de 45 s).
//    - Al arrancar prueba el servidor y te dice en el LCD si la clave
//      o el ID del lector estan mal.
//    - Mensajes distintos: bloqueada, alumno inactivo, lector apagado,
//      dia sin clases, tarjeta reasignada, vinculando desde la web.
//    - Tarjeta maestra igual que antes: borra el WiFi y abre el portal.
// ============================================================

#include <WiFi.h>
#include <WiFiManager.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <MFRC522.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#include <time.h>

// ── Configuracion API ────────────────────────────────────────
#define API_BASE_URL   "https://attendio-api.onrender.com/api/v1"
// Pon aqui la API_KEY que tienes en Render (o la credencial propia
// del lector que generas en la web: Lectores > Generar credencial).
// NO subas este archivo a GitHub con la clave puesta.
#define API_KEY        "PON_AQUI_TU_API_KEY"
// ID del lector tal como aparece en la web (Lectores).
#define READER_ID      "reader-entrada-principal"

#define FW_VERSION     "2.1-16x2"

// ── Tarjeta maestra: borra el WiFi y abre el portal ──────────
#define MASTER_UID     "C3D7E0F7"

// ── TLS ──────────────────────────────────────────────────────
// 1 = no valida el certificado (solo para pruebas en el banco).
// Para produccion se debe poner 0 y cargar el certificado raiz.
#define TLS_INSECURE_TEST  1

// ── WiFiManager ──────────────────────────────────────────────
#define WIFI_AP_NAME   "Beehive-Setup"
#define WIFI_AP_PASS   "beehive2026"

// ── Pines hardware ───────────────────────────────────────────
#define RC522_SS_PIN   21
#define RC522_RST_PIN  22
#define LCD_SDA_PIN    25
#define LCD_SCL_PIN    26
#define LCD_ADDRESS    0x27
#define LED_RED_PIN    27
#define LED_BLUE_PIN   33
#define BUZZER_PIN     32

// ── Tiempos ──────────────────────────────────────────────────
#define RFID_DEBOUNCE_MS   2000
#define HTTP_TIMEOUT_MS    8000
#define HEARTBEAT_MS       20000
#define SYNC_INTERVAL_MS   15000
#define RESULT_DISPLAY_MS  2500
#define MAX_QUEUE_SIZE     200
#define SYNC_BATCH         4
#define NTP_UTC_OFFSET     -21600
#define EPOCH_MIN_VALID    1700000000L

// ── Variables globales ───────────────────────────────────────
MFRC522 mfrc522(RC522_SS_PIN, RC522_RST_PIN);
LiquidCrystal_I2C lcd(LCD_ADDRESS, 16, 2);
Preferences nvs;
WiFiManager wm;
WiFiClientSecure secureClient;

String lastUID = "";
unsigned long lastReadAt = 0;
unsigned long lastSync = 0;
unsigned long lastHeartbeat = 0;
unsigned long resultShownAt = 0;
bool showingResult = false;
int queueCount = 0;
long lastLatencyMs = 0;
String lastErrorText = "";
bool lastSyncOk = true;

String lcdRow0 = "";
String lcdRow1 = "";

// ── Prototipos ───────────────────────────────────────────────
bool wifiConnect();
void wifiMaintain();
bool ntpSync();
bool timeSynced();
String ntpTimestamp();
String ntpTime();
String rfidRead();
String newEventId();
String foldText(String s);
int postScan(String uid, String eventId, long epoch, bool offline, String &bodyOut);
void showScanResult(int code, String body, String uid);
bool shouldQueue(int code);
void queuePush(String uid, String eventId, long epoch);
void syncQueue();
void queueRemoveFirst(int n);
int heartbeat();
void bootServerCheck();
void lcdRow(int row, String text);
void lcdMsg(String l1, String l2);
void ledFlash(int pin, int times, int ms);
void beep(int times, int ms);
void portalCallback(WiFiManager *w);
void handleSerial();

// ────────────────────────────────────────────────────────────
// SETUP
// ────────────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  delay(300);

  pinMode(LED_RED_PIN, OUTPUT);
  pinMode(LED_BLUE_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(LED_RED_PIN, LOW);
  digitalWrite(LED_BLUE_PIN, HIGH);

  // LCD
  Wire.begin(LCD_SDA_PIN, LCD_SCL_PIN);
  lcd.init();
  lcd.backlight();
  lcdMsg("ATTENDVO", "Iniciando...");

  // NVS
  nvs.begin("rfid", false);
  queueCount = nvs.getInt("cnt", 0);
  if (queueCount < 0 || queueCount > MAX_QUEUE_SIZE) queueCount = 0;
  Serial.println("Cola offline: " + String(queueCount));

  // TLS
#if TLS_INSECURE_TEST
  secureClient.setInsecure();
  Serial.println("AVISO: TLS sin validar (solo pruebas)");
#endif

  // RC522
  SPI.begin(18, 19, 23, RC522_SS_PIN);
  mfrc522.PCD_Init();

  byte version = mfrc522.PCD_ReadRegister(MFRC522::VersionReg);
  Serial.print("RC522 version: 0x");
  Serial.println(version, HEX);

  if (version == 0x00 || version == 0xFF) {
    Serial.println("ERROR: RC522 no detectado.");
    lcdMsg("RC522 Error", "Revisa cables");
    ledFlash(LED_RED_PIN, 5, 150);
  } else {
    mfrc522.PCD_SetAntennaGain(MFRC522::RxGain_max);
    Serial.println("RC522 OK");
  }

  // WiFi con WiFiManager
  if (wifiConnect()) {
    Serial.println("WiFi OK: " + WiFi.localIP().toString());
    lcdMsg("WiFi OK!", WiFi.localIP().toString());
    delay(800);

    lcdMsg("Sincronizando", "hora...");
    ntpSync();

    bootServerCheck();
    syncQueue();
  } else {
    Serial.println("Sin WiFi - modo offline");
    lcdMsg("Sin WiFi", "Modo offline");
    delay(1200);
  }

  digitalWrite(LED_BLUE_PIN, LOW);
  beep(1, 100);
  lcdMsg("Bienvenido!", "Acerque tarjeta");
  Serial.println("Sistema listo. Comandos serial: W = borrar WiFi, S = estado");
  Serial.println("Tarjeta maestra: " + String(MASTER_UID));
}

// ────────────────────────────────────────────────────────────
// LOOP
// ────────────────────────────────────────────────────────────
void loop() {
  wifiMaintain();
  handleSerial();

  unsigned long now = millis();

  if (showingResult && (now - resultShownAt > RESULT_DISPLAY_MS)) {
    lcdMsg("Bienvenido!", "Acerque tarjeta");
    showingResult = false;
  }

  if (WiFi.status() == WL_CONNECTED && queueCount > 0 && (now - lastSync > SYNC_INTERVAL_MS)) {
    lastSync = now;
    syncQueue();
  }

  if (WiFi.status() == WL_CONNECTED && (now - lastHeartbeat > HEARTBEAT_MS)) {
    lastHeartbeat = now;
    heartbeat();
  }

  String uid = rfidRead();
  if (uid == "") return;

  Serial.println("UID leido: " + uid);

  // ── TARJETA MAESTRA ──────────────────────────────────────
  if (uid == String(MASTER_UID)) {
    Serial.println("TARJETA MAESTRA detectada - borrando WiFi...");
    lcdMsg("Tarjeta Maestra", "Borrando WiFi..");
    ledFlash(LED_RED_PIN, 3, 150);
    beep(3, 100);
    delay(800);
    lcdMsg("Reiniciando...", "Beehive-Setup");
    delay(500);
    wm.resetSettings();
    ESP.restart();
    return;
  }

  digitalWrite(LED_BLUE_PIN, HIGH);
  beep(1, 50);

  long epoch = 0;
  if (timeSynced()) epoch = (long)time(nullptr);
  String eventId = newEventId();

  if (WiFi.status() == WL_CONNECTED) {
    String body = "";
    int code = postScan(uid, eventId, epoch, false, body);
    if (shouldQueue(code)) {
      queuePush(uid, eventId, epoch);
      lcdMsg("Sin conexion", "Guardado local");
      ledFlash(LED_BLUE_PIN, 2, 120);
      beep(1, 150);
      resultShownAt = millis();
      showingResult = true;
    } else {
      showScanResult(code, body, uid);
    }
  } else {
    queuePush(uid, eventId, epoch);
    lcdMsg("Sin conexion", "Guardado local");
    ledFlash(LED_BLUE_PIN, 2, 120);
    beep(1, 150);
    resultShownAt = millis();
    showingResult = true;
  }

  digitalWrite(LED_BLUE_PIN, LOW);
}

// ────────────────────────────────────────────────────────────
// Comandos por Monitor Serie
// ────────────────────────────────────────────────────────────
void handleSerial() {
  while (Serial.available() > 0) {
    int c = Serial.read();
    if (c == 'W' || c == 'w') {
      Serial.println("Borrando WiFi y reiniciando...");
      lcdMsg("Borrando WiFi", "Reiniciando...");
      delay(400);
      wm.resetSettings();
      ESP.restart();
    } else if (c == 'S' || c == 's') {
      Serial.println("---- ESTADO ----");
      Serial.println("Version: " + String(FW_VERSION));
      Serial.println("Lector: " + String(READER_ID));
      Serial.println("WiFi: " + String(WiFi.status() == WL_CONNECTED ? "conectado" : "desconectado") + "  RSSI " + String(WiFi.RSSI()));
      Serial.println("Hora NTP: " + String(timeSynced() ? ntpTimestamp() : "sin sincronizar"));
      Serial.println("Pendientes: " + String(queueCount));
      Serial.println("Ultimo error: " + lastErrorText);
    }
  }
}

// ────────────────────────────────────────────────────────────
// WIFI con WiFiManager
// ────────────────────────────────────────────────────────────
void portalCallback(WiFiManager *w) {
  Serial.println("Portal WiFi abierto: " + String(WIFI_AP_NAME));
  lcdMsg("Config WiFi", WIFI_AP_NAME);
  for (int i = 0; i < 3; i++) {
    digitalWrite(LED_BLUE_PIN, HIGH); delay(200);
    digitalWrite(LED_BLUE_PIN, LOW);  delay(200);
  }
}

bool wifiConnect() {
  lcdMsg("Conectando", "WiFi...");

  wm.setAPCallback(portalCallback);
  wm.setConnectTimeout(20);
  wm.setConfigPortalTimeout(180);

  bool connected = wm.autoConnect(WIFI_AP_NAME, WIFI_AP_PASS);

  if (!connected) {
    Serial.println("WiFiManager: no se conecto");
    return false;
  }
  WiFi.setSleep(false);
  return true;
}

void wifiMaintain() {
  static unsigned long lastCheck = 0;
  if (millis() - lastCheck < 5000) return;
  lastCheck = millis();

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("WiFi caido, reconectando...");
    WiFi.reconnect();
  }
}

// ────────────────────────────────────────────────────────────
// NTP
// ────────────────────────────────────────────────────────────
bool ntpSync() {
  configTime(NTP_UTC_OFFSET, 0, "pool.ntp.org", "time.nist.gov");
  struct tm timeinfo;
  int attempts = 0;
  while (!getLocalTime(&timeinfo) && attempts < 10) {
    delay(500);
    attempts++;
  }
  if (attempts >= 10) {
    Serial.println("NTP sync fallo");
    return false;
  }
  Serial.println("NTP OK: " + ntpTimestamp());
  return true;
}

bool timeSynced() {
  return time(nullptr) > EPOCH_MIN_VALID;
}

String ntpTimestamp() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 10)) return "";
  char buf[25];
  strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S", &timeinfo);
  return String(buf);
}

String ntpTime() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 10)) return "--:--";
  char buf[6];
  strftime(buf, sizeof(buf), "%H:%M", &timeinfo);
  return String(buf);
}

// ────────────────────────────────────────────────────────────
// RFID
// ────────────────────────────────────────────────────────────
String rfidRead() {
  if (!mfrc522.PICC_IsNewCardPresent()) return "";
  if (!mfrc522.PICC_ReadCardSerial())   return "";

  String uid = "";
  for (byte i = 0; i < mfrc522.uid.size; i++) {
    if (mfrc522.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(mfrc522.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();

  mfrc522.PICC_HaltA();
  mfrc522.PCD_StopCrypto1();

  unsigned long now = millis();
  if (uid == lastUID && (now - lastReadAt) < RFID_DEBOUNCE_MS) return "";
  lastUID = uid;
  lastReadAt = now;
  return uid;
}

// Identificador unico del escaneo (el servidor lo usa para no duplicar).
String newEventId() {
  uint32_t a = esp_random();
  uint32_t b = esp_random();
  return String(a, HEX) + String(b, HEX);
}

// ────────────────────────────────────────────────────────────
// API
// ────────────────────────────────────────────────────────────
// Envia un escaneo. Devuelve el codigo HTTP (o <=0 si no hubo respuesta).
int postScan(String uid, String eventId, long epoch, bool offline, String &bodyOut) {
  HTTPClient http;
  String url = String(API_BASE_URL) + "/attendance/register";

  http.begin(secureClient, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-api-key", API_KEY);
  http.addHeader("x-reader-id", READER_ID);
  http.setReuse(false);
  http.setTimeout(HTTP_TIMEOUT_MS);

  StaticJsonDocument<384> doc;
  doc["rfidUid"]  = uid;
  doc["readerId"] = READER_ID;
  doc["eventId"]  = eventId;
  if (epoch > EPOCH_MIN_VALID) {
    doc["eventTime"]   = epoch;
    doc["timeQuality"] = "NTP";
  } else {
    doc["timeQuality"] = "NONE";
  }
  if (offline) doc["offline"] = true;
  String body;
  serializeJson(doc, body);

  unsigned long t0 = millis();
  int code = http.POST(body);
  lastLatencyMs = (long)(millis() - t0);
  Serial.printf("[HTTP] POST register -> %d (%ld ms)\n", code, lastLatencyMs);

  if (code > 0) {
    bodyOut = http.getString();
    Serial.println(bodyOut);
  } else {
    bodyOut = "";
    lastErrorText = http.errorToString(code);
    Serial.println("[HTTP] error: " + lastErrorText);
  }
  http.end();
  return code;
}

// Sin respuesta, error del servidor o limite de peticiones: se guarda para reintentar.
bool shouldQueue(int code) {
  if (code <= 0) return true;
  if (code >= 500) return true;
  return false;
}

// Quita acentos y caracteres que el LCD no puede mostrar.
String foldText(String s) {
  String o = "";
  int n = s.length();
  for (int i = 0; i < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c < 0x80) {
      o += (char)c;
    } else if (c == 0xC3 && i + 1 < n) {
      i++;
      unsigned char d = (unsigned char)s[i];
      char r = 0;
      if (d >= 0x80 && d <= 0x85) r = 'A';
      else if (d >= 0x88 && d <= 0x8B) r = 'E';
      else if (d >= 0x8C && d <= 0x8F) r = 'I';
      else if (d == 0x91) r = 'N';
      else if (d >= 0x92 && d <= 0x96) r = 'O';
      else if (d >= 0x99 && d <= 0x9C) r = 'U';
      else if (d >= 0xA0 && d <= 0xA5) r = 'a';
      else if (d >= 0xA8 && d <= 0xAB) r = 'e';
      else if (d >= 0xAC && d <= 0xAF) r = 'i';
      else if (d == 0xB1) r = 'n';
      else if (d >= 0xB2 && d <= 0xB6) r = 'o';
      else if (d >= 0xB9 && d <= 0xBC) r = 'u';
      if (r != 0) o += r;
    }
  }
  return o;
}

// Muestra en el LCD, LEDs y buzzer lo que respondio el servidor.
void showScanResult(int code, String body, String uid) {
  StaticJsonDocument<768> res;
  DeserializationError err = deserializeJson(res, body);

  String result = "";
  String codeStr = "";
  String name = "Estudiante";
  String status = "PRESENT";
  bool dup = false;

  if (!err) {
    const char *r = res["result"] | "";
    result = String(r);
    const char *cd = res["code"] | "";
    codeStr = String(cd);
    const char *nm = res["studentName"] | "";
    if (nm[0] == 0) nm = res["student"]["firstName"] | "";
    if (nm[0] != 0) name = String(nm);
    const char *st = res["status"] | "PRESENT";
    status = String(st);
    dup = res["duplicate"] | false;
    if (!dup) dup = res["isDuplicate"] | false;
  }
  name = foldText(name);

  if (code == 200 || code == 201) {
    if (result == "link_detected") {
      lcdMsg("Tarjeta leida", "Vincular en web");
      ledFlash(LED_BLUE_PIN, 2, 120);
      beep(1, 150);
    } else if (result == "time_review") {
      lcdMsg(name, "Hora a revisar");
      ledFlash(LED_BLUE_PIN, 2, 120);
      beep(2, 80);
    } else if (result == "non_school_day") {
      lcdMsg(name, "Dia sin clases");
      ledFlash(LED_BLUE_PIN, 2, 120);
      beep(1, 150);
    } else if (result == "attendance_duplicate" || dup) {
      lcdMsg(name, "Ya registrado");
      ledFlash(LED_BLUE_PIN, 3, 100);
      beep(1, 150);
    } else if (result == "late_arrival" || status == "LATE") {
      lcdMsg(name, "Tarde " + ntpTime());
      ledFlash(LED_RED_PIN, 2, 150);
      beep(2, 80);
    } else {
      lcdMsg(name, "Presente " + ntpTime());
      ledFlash(LED_BLUE_PIN, 2, 150);
      beep(1, 300);
    }
  } else if (code == 404) {
    String shortUid = uid.length() > 16 ? uid.substring(0, 16) : uid;
    lcdMsg("No registrada", shortUid);
    ledFlash(LED_RED_PIN, 3, 120);
    beep(3, 80);
    Serial.println(">>> UID NO REGISTRADO: " + uid + " <<<");
  } else if (code == 401) {
    lcdMsg("Error estacion", "Clave invalida");
    ledFlash(LED_RED_PIN, 4, 100);
    beep(3, 200);
    Serial.println("[API] 401: la API_KEY no coincide con la de Render / credencial del lector");
  } else if (code == 403) {
    if (result == "card_blocked") {
      lcdMsg("Tarjeta bloq.", "Ver coordinacion");
    } else if (result == "inactive_student") {
      lcdMsg("Alumno inactivo", "Ver coordinacion");
    } else if (result == "reader_disabled") {
      lcdMsg("Lector apagado", "Activar en web");
    } else {
      lcdMsg("Error estacion", "ID o lector off");
      Serial.println("[API] 403: ID del lector inexistente o lector desactivado (" + result + " " + codeStr + ")");
    }
    ledFlash(LED_RED_PIN, 3, 120);
    beep(3, 200);
  } else if (code == 409) {
    lcdMsg("Tarjeta cambiada", "Ver coordinacion");
    ledFlash(LED_RED_PIN, 3, 120);
    beep(3, 100);
  } else if (code == 429) {
    lcdMsg("Muy rapido", "Espere un poco");
    ledFlash(LED_RED_PIN, 2, 120);
    beep(2, 100);
  } else {
    lcdMsg("Error " + String(code), "Intente de nuevo");
    ledFlash(LED_RED_PIN, 2, 120);
    beep(2, 100);
    Serial.println("[API] respuesta inesperada " + String(code) + " " + result);
  }

  resultShownAt = millis();
  showingResult = true;
}

// ────────────────────────────────────────────────────────────
// COLA OFFLINE (en NVS, sobrevive a reinicios)
// ────────────────────────────────────────────────────────────
void queuePush(String uid, String eventId, long epoch) {
  if (queueCount >= MAX_QUEUE_SIZE) {
    Serial.println("Cola llena, se descarta el evento");
    return;
  }

  StaticJsonDocument<192> doc;
  doc["u"] = uid;
  doc["i"] = eventId;
  doc["e"] = epoch;
  String val;
  serializeJson(doc, val);

  String key = "q" + String(queueCount);
  nvs.putString(key.c_str(), val);
  queueCount++;
  nvs.putInt("cnt", queueCount);
  Serial.println("Offline (" + String(queueCount) + "): " + uid);
}

// Quita los primeros n eventos y corre el resto.
void queueRemoveFirst(int n) {
  if (n <= 0) return;
  if (n > queueCount) n = queueCount;
  for (int i = n; i < queueCount; i++) {
    String src = "q" + String(i);
    String dst = "q" + String(i - n);
    String val = nvs.getString(src.c_str(), "");
    nvs.putString(dst.c_str(), val);
  }
  for (int i = queueCount - n; i < queueCount; i++) {
    String k = "q" + String(i);
    nvs.remove(k.c_str());
  }
  queueCount -= n;
  nvs.putInt("cnt", queueCount);
}

// Reenvia hasta SYNC_BATCH eventos guardados, de uno en uno.
// Un evento sale de la cola cuando el servidor lo responde (aunque sea
// "no registrada"); si no hay respuesta, o es 401/429/5xx, se queda.
void syncQueue() {
  if (queueCount == 0) return;
  if (WiFi.status() != WL_CONNECTED) return;

  int done = 0;
  bool allOk = true;

  for (int i = 0; i < queueCount && i < SYNC_BATCH; i++) {
    String key = "q" + String(i);
    String val = nvs.getString(key.c_str(), "");
    String uid = "";
    String eventId = "";
    long epoch = 0;

    if (val != "") {
      StaticJsonDocument<192> item;
      if (deserializeJson(item, val) == DeserializationError::Ok) {
        const char *u = item["u"] | "";
        const char *e = item["i"] | "";
        uid = String(u);
        eventId = String(e);
        epoch = item["e"] | 0L;
      }
    }

    // Entrada vacia o de formato viejo: se descarta.
    if (uid == "") { done++; continue; }
    if (eventId == "") eventId = newEventId();

    String body = "";
    int code = postScan(uid, eventId, epoch, true, body);
    if (code == 200 || code == 201 || code == 404 || code == 400 || code == 403 || code == 409) {
      done++;
    } else {
      allOk = false;
      break;
    }
  }

  queueRemoveFirst(done);
  lastSyncOk = allOk;
  if (done > 0) Serial.println("Cola: enviados " + String(done) + ", quedan " + String(queueCount));
}

// ────────────────────────────────────────────────────────────
// HEARTBEAT
// ────────────────────────────────────────────────────────────
int heartbeat() {
  HTTPClient http;
  http.begin(secureClient, String(API_BASE_URL) + "/readers/" + READER_ID + "/heartbeat");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-api-key", API_KEY);
  http.addHeader("x-reader-id", READER_ID);
  http.setReuse(false);
  http.setTimeout(HTTP_TIMEOUT_MS);

  StaticJsonDocument<320> doc;
  doc["readerId"]        = READER_ID;
  doc["firmwareVersion"] = FW_VERSION;
  doc["wifiRssi"]        = WiFi.RSSI();
  doc["pendingEvents"]   = queueCount;
  doc["latencyMs"]       = lastLatencyMs;
  doc["synced"]          = lastSyncOk;
  doc["ipAddress"]       = WiFi.localIP().toString();
  if (lastErrorText != "") doc["lastError"] = lastErrorText;

  String body;
  serializeJson(doc, body);
  int code = http.POST(body);
  Serial.printf("[HEARTBEAT] -> %d\n", code);
  http.end();
  return code;
}

// Prueba al arrancar: avisa en el LCD si la clave o el ID estan mal.
void bootServerCheck() {
  lcdMsg("Probando", "servidor...");
  int code = heartbeat();
  if (code == 200 || code == 201 || code == 204) {
    lcdMsg("Servidor OK", String(READER_ID).substring(0, 16));
    delay(700);
  } else if (code == 401) {
    lcdMsg("Error estacion", "Clave invalida");
    Serial.println("[API] 401: revisa API_KEY");
    ledFlash(LED_RED_PIN, 4, 100);
    beep(3, 200);
    delay(2500);
  } else if (code == 403 || code == 404) {
    lcdMsg("Error estacion", "ID lector malo");
    Serial.println("[API] " + String(code) + ": el READER_ID no existe en la web o esta desactivado");
    ledFlash(LED_RED_PIN, 4, 100);
    beep(3, 200);
    delay(2500);
  } else {
    lcdMsg("Sin servidor", "Se reintentara");
    Serial.println("[API] heartbeat sin respuesta: " + String(code));
    delay(1200);
  }
}

// ────────────────────────────────────────────────────────────
// LCD 16x2 (solo reescribe la fila si cambio, sin parpadeo)
// ────────────────────────────────────────────────────────────
void lcdRow(int row, String text) {
  text = foldText(text);
  if (text.length() > 16) text = text.substring(0, 16);
  while (text.length() < 16) text += " ";
  if (row == 0) {
    if (text == lcdRow0) return;
    lcdRow0 = text;
  } else {
    if (text == lcdRow1) return;
    lcdRow1 = text;
  }
  lcd.setCursor(0, row);
  lcd.print(text);
}

void lcdMsg(String l1, String l2) {
  lcdRow(0, l1);
  lcdRow(1, l2);
}

// ────────────────────────────────────────────────────────────
// INDICADORES
// ────────────────────────────────────────────────────────────
void ledFlash(int pin, int times, int ms) {
  for (int i = 0; i < times; i++) {
    digitalWrite(pin, HIGH); delay(ms);
    digitalWrite(pin, LOW);
    if (i < times - 1) delay(ms);
  }
}

void beep(int times, int ms) {
  for (int i = 0; i < times; i++) {
    tone(BUZZER_PIN, 3500, ms);
    delay(ms);
    noTone(BUZZER_PIN);
    if (i < times - 1) delay(80);
  }
}
