// ============================================================
//  ATTENDVO - Estacion RFID  (PN532 + LCD 20x4, funcionamiento como tu codigo anterior)
//  Beehive International School
// ============================================================
//  PLACA: NodeMCU ESP-32S V1.1 (38 pines)
//  PN532 (SPI hardware, SW1=OFF, SW2=ON):
//    VCC->3V3  GND->GND  SCK->18  MISO->19  MOSI->23  SS->5
//  BSS138 (nivel logico):  LV->3V3  HV->5V  GND->GND
//    LV1->GPIO21 (SDA)  LV2->GPIO22 (SCL)
//  LCD 20x4 I2C (0x27):  VCC->5V  GND->GND  SDA->HV1  SCL->HV2
//  Buzzer activo:  S->GPIO27  VCC->3V3  GND->GND
// ============================================================
//  LIBRERIAS (Library Manager):
//    - Adafruit PN532  (y Adafruit BusIO)
//    - ArduinoJson by Benoit Blanchon (v6.x o v7.x)
//    - LiquidCrystal_I2C by Frank de Brabander
//    - WiFiManager by tzapu (v2.x)
// ============================================================
//  IGUAL QUE TU CODIGO ANTERIOR: WiFiManager "Beehive-Setup", tarjeta
//  maestra que borra el WiFi, cola offline, NTP, heartbeat.
//  MEJORAS: eventId (sin duplicados al reintentar), cola offline que
//  si se sincroniza, hora NTP del evento, buzzer sin bloqueos, pantalla
//  sin parpadeo (solo reescribe lo que cambia), lectura rapida del
//  PN532, prueba del servidor al arrancar y mensajes por resultado.
// ============================================================

#include <WiFi.h>
#include <WiFiManager.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <Adafruit_PN532.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#include <time.h>
#include <esp_timer.h>

// ── Configuracion API ────────────────────────────────────────
#define API_BASE_URL   "https://attendio-api.onrender.com/api/v1"
// Pon aqui la API_KEY que tienes en Render (o la credencial propia
// del lector que generas en la web: Lectores > Generar credencial).
// NO subas este archivo a GitHub con la clave puesta.
#define API_KEY        "PON_AQUI_TU_API_KEY"
// ID del lector tal como aparece en la web (Lectores).
#define READER_ID      "reader-entrada-principal"

#define FW_VERSION     "2.5-20x4-pn532"

// ── Tarjeta maestra: borra el WiFi y abre el portal ──────────
#define MASTER_UID     "C3D7E0F7"

// ── TLS ──────────────────────────────────────────────────────
// 1 = no valida el certificado (solo para pruebas en el banco).
// Para produccion se debe poner 0 y cargar el certificado raiz.
#define TLS_INSECURE_TEST  1

// ── WiFiManager ──────────────────────────────────────────────
#define WIFI_AP_NAME   "Beehive-Setup"
#define WIFI_AP_PASS   "beehive2026"

// ── Pines hardware (NO cambiar sin avisar) ───────────────────
#define PN532_SCK      18
#define PN532_MISO     19
#define PN532_MOSI     23
#define PN532_SS       5
#define LCD_SDA_PIN    21
#define LCD_SCL_PIN    22
#define LCD_ADDRESS    0x27
#define BUZZER_PIN     27
#define BUZZER_ACTIVE_HIGH 1     // 0 si tu modulo suena con LOW

// ── Tiempos ──────────────────────────────────────────────────
#define RFID_DEBOUNCE_MS   2000
#define RFID_POLL_MS       40
#define RFID_HEALTH_MS     30000
#define HTTP_TIMEOUT_MS    8000
#define HEARTBEAT_MS       20000
#define HEARTBEAT_LINK_MS  2000     // mas seguido mientras se vinculan tarjetas
#define SYNC_INTERVAL_MS   15000
#define RESULT_DISPLAY_MS  3000
#define MAX_QUEUE_SIZE     200
#define SYNC_BATCH         4
#define NTP_UTC_OFFSET     -21600
#define EPOCH_MIN_VALID    1700000000L
#define TIME_WAIT_MS       300000UL   // espera maxima de la hora NTP antes de enviar lecturas sin hora

// ── Variables globales ───────────────────────────────────────
Adafruit_PN532 nfc(PN532_SS);
LiquidCrystal_I2C lcd(LCD_ADDRESS, 20, 4);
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

// Hora de lecturas hechas sin NTP: cada arranque tiene un id al azar y cada lectura guarda el
// segundo desde el arranque en que paso. Con eso, al volver la hora NTP en el MISMO arranque,
// se calcula la hora real de la lectura (ver syncQueue).
uint32_t bootId = 0;
bool ntpStarted = false;
unsigned long timeWaitFrom = 0;

// Modo vinculacion (lo ordena la web; llega en la respuesta del heartbeat)
bool linkMode = false;
String linkState = "";      // ACTIVE | DETECTED | CONFIRMED | CANCELLED | EXPIRED
String linkUid = "";
String linkName = "";
String linkLastName = "";   // ultimo nombre confirmado (para detectar una nueva vinculacion)
unsigned long linkSeenAt = 0;

String lcdCache[4] = {"", "", "", ""};
bool rfidReady = false;
unsigned long lastHealth = 0;
unsigned long lastFooter = 0;

// Buzzer sin bloqueos
int bzPhase = 0;
int bzCount = 0;
int bzOnMs = 0;
unsigned long bzT = 0;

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
int postScan(String uid, String eventId, long epoch, bool estimated, bool offline, String &bodyOut);
uint32_t uptimeSec();
void showScanResult(int code, String body, String uid);
bool shouldQueue(int code);
bool serverTrouble(int code, const String &body);
bool permanentAnswer(int code, const String &body);
bool queuePush(String uid, String eventId, long epoch);
void showQueued(bool saved, const char *why);
void syncQueue();
void queueRemoveFirst(int n);
int heartbeat();
void bootServerCheck();
void lcdRow(int row, String text);
void lcdMsg(String l1, String l2);
void lcdShow(String l0, String l1, String l2, String l3);
void lcdIdle();
void lcdLink();
void applyLinking(JsonVariant lk);
void buzzerWrite(bool on);
void beepNow(int ms);
void buzzerTick();
bool rfidBegin();
bool rfidHealth();
void beep(int times, int ms);
void portalCallback(WiFiManager *w);
void handleSerial();

// ────────────────────────────────────────────────────────────
// SETUP
// ────────────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  delay(300);

  pinMode(BUZZER_PIN, OUTPUT);
  buzzerWrite(false);

  // PN532 primero (antes de pantalla y WiFi), como en la prueba fisica
  rfidReady = rfidBegin();

  // LCD
  Wire.begin(LCD_SDA_PIN, LCD_SCL_PIN);
  Wire.setClock(100000);
  lcd.init();
  lcd.backlight();
  lcdMsg("Iniciando...", "");
  if (!rfidReady) {
    lcdShow("ATTENDVO", "ERROR LECTOR RFID", "Revise cables PN532", "SW1 OFF - SW2 ON");
    beep(3, 200);
    delay(2500);
  }

  bootId = esp_random();

  // NVS
  nvs.begin("rfid", false);
  queueCount = nvs.getInt("cnt", 0);
  if (queueCount < 0 || queueCount > MAX_QUEUE_SIZE) queueCount = 0;
  Serial.println("Cola offline: " + String(queueCount));

  // TLS
  // Sin esto el saludo TLS puede esperar hasta 2 min si el servidor no contesta y la
  // estacion deja de leer tarjetas mientras tanto.
  secureClient.setHandshakeTimeout(8);
#if TLS_INSECURE_TEST
  secureClient.setInsecure();
  Serial.println("AVISO: TLS sin validar (solo pruebas)");
#endif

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

  beep(1, 100);
  lcdIdle();
  Serial.println("Sistema listo. Comandos serial: W = borrar WiFi, S = estado");
  Serial.println("Tarjeta maestra: " + String(MASTER_UID));
}

// ────────────────────────────────────────────────────────────
// LOOP
// ────────────────────────────────────────────────────────────
void loop() {
  buzzerTick();
  wifiMaintain();
  handleSerial();

  // Si arranco sin WiFi, la hora NTP se pide en cuanto vuelve la conexion (antes nunca se pedia).
  if (WiFi.status() == WL_CONNECTED && !ntpStarted) {
    configTime(NTP_UTC_OFFSET, 0, "pool.ntp.org", "time.nist.gov");
    ntpStarted = true;
    Serial.println("NTP solicitado (WiFi recuperado)");
  }

  unsigned long now = millis();

  if (showingResult && (now - resultShownAt > RESULT_DISPLAY_MS)) {
    showingResult = false;
    if (linkMode) lcdLink(); else lcdIdle();
  }

  // Pie de la pantalla de espera (hora / WiFi / pendientes)
  if (!showingResult && (now - lastFooter > 1000)) {
    lastFooter = now;
    if (linkMode) lcdLink(); else lcdIdle();
  }

  // Salud del PN532
  if (now - lastHealth > RFID_HEALTH_MS) {
    lastHealth = now;
    if (!rfidHealth()) {
      lcdShow("ATTENDVO", "ERROR LECTOR RFID", "Reiniciando...", "Avise a TI");
    }
  }

  if (WiFi.status() == WL_CONNECTED && queueCount > 0 && (now - lastSync > SYNC_INTERVAL_MS)) {
    lastSync = now;
    syncQueue();
  }

  if (WiFi.status() == WL_CONNECTED && (now - lastHeartbeat > (linkMode ? HEARTBEAT_LINK_MS : HEARTBEAT_MS))) {
    lastHeartbeat = now;
    heartbeat();
  }

  String uid = rfidRead();
  if (uid == "") return;

  Serial.println("UID leido: " + uid);

  // ── TARJETA MAESTRA ──────────────────────────────────────
  if (uid == String(MASTER_UID)) {
    Serial.println("TARJETA MAESTRA detectada - borrando WiFi...");
    lcdMsg("Tarjeta Maestra", "Borrando WiFi...");
    beepNow(100); delay(100); beepNow(100); delay(100); beepNow(100);
    delay(600);
    lcdMsg("Reiniciando...", "Beehive-Setup");
    delay(500);
    wm.resetSettings();
    ESP.restart();
    return;
  }

  beepNow(40);
  lcdMsg("Leyendo...", uid);

  long epoch = 0;
  if (timeSynced()) epoch = (long)time(nullptr);
  String eventId = newEventId();

  // En modo vinculacion un escaneo NUNCA se guarda como asistencia offline: si no hay servidor,
  // no se vincula nada (la web es la que confirma).
  if (linkMode && millis() - linkSeenAt > 60000UL) linkMode = false;   // orden vieja: se descarta
  if (linkMode && WiFi.status() != WL_CONNECTED) {
    lcdShow("SIN CONEXION", "No se vinculo", "Intente de nuevo", "");
    beep(3, 80);
    resultShownAt = millis();
    showingResult = true;
    return;
  }

  if (WiFi.status() == WL_CONNECTED) {
    String body = "";
    int code = postScan(uid, eventId, epoch, false, false, body);
    if (serverTrouble(code, body) && linkMode) {
      lcdShow("SIN SERVIDOR", "No se vinculo", "Intente de nuevo", "");
      beep(3, 80);
      resultShownAt = millis();
      showingResult = true;
    } else if (code == 401) {
      // Clave de la estacion mala: se guarda la lectura (no se pierde la asistencia)
      // y se avisa, porque no se va a enviar hasta que se corrija la clave.
      showQueued(queuePush(uid, eventId, epoch), "Clave invalida");
    } else if (serverTrouble(code, body)) {
      showQueued(queuePush(uid, eventId, epoch), "Sin servidor");
    } else {
      showScanResult(code, body, uid);
    }
  } else {
    showQueued(queuePush(uid, eventId, epoch), "Sin conexion");
  }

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
}

bool wifiConnect() {
  lcdMsg("Conectando", "WiFi...");

  wm.setAPCallback(portalCallback);
  wm.setConnectTimeout(20);
  wm.setConfigPortalTimeout(180);
  // Con una red ya guardada NO se abre el portal al arrancar: si el router esta apagado
  // la estacion arranca en modo offline y guarda lecturas (antes se quedaba 3 min en el
  // portal sin leer tarjetas). Para cambiar de red se usa la tarjeta maestra o "W" por serie.
  if (wm.getWiFiIsSaved()) wm.setEnableConfigPortal(false);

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
  ntpStarted = true;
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

// Segundos desde el arranque. A diferencia de millis(), no se desborda a los 49 dias.
uint32_t uptimeSec() {
  return (uint32_t)(esp_timer_get_time() / 1000000LL);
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
bool rfidBegin() {
  pinMode(PN532_SS, OUTPUT);
  digitalWrite(PN532_SS, HIGH);
  SPI.begin(PN532_SCK, PN532_MISO, PN532_MOSI, PN532_SS);
  delay(300);
  for (int intento = 1; intento <= 3; intento++) {
    nfc.begin();
    delay(300);
    uint32_t fw = nfc.getFirmwareVersion();
    if (fw) {
      Serial.printf("[RFID] PN532 OK chip 0x%02X firmware %u.%u\n", (fw >> 24) & 0xFF, (fw >> 16) & 0xFF, (fw >> 8) & 0xFF);
      delay(100);
      bool sam = nfc.SAMConfig();
      nfc.setPassiveActivationRetries(0x02);
      Serial.println(sam ? "[RFID] SAMConfig OK" : "[RFID] SAMConfig ERROR");
      if (sam) return true;
    }
    Serial.printf("[RFID] intento %d/3 fallido\n", intento);
    delay(300);
  }
  Serial.println("[RFID] PN532 no detectado: revisa SCK18 MISO19 MOSI23 SS5, SW1 OFF y SW2 ON");
  return false;
}

// Si el PN532 deja de responder, lo reinicia.
bool rfidHealth() {
  if (!rfidReady) { rfidReady = rfidBegin(); return rfidReady; }
  if (nfc.getFirmwareVersion()) return true;
  Serial.println("[RFID] El PN532 no responde, reiniciando...");
  rfidReady = rfidBegin();
  return rfidReady;
}

String rfidRead() {
  if (!rfidReady) return "";
  uint8_t raw[10];
  uint8_t len = 0;
  if (!nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, raw, &len, RFID_POLL_MS)) return "";
  if (len != 4 && len != 7 && len != 10) return "";

  String uid = "";
  char b[3];
  for (uint8_t i = 0; i < len; i++) {
    snprintf(b, sizeof(b), "%02X", raw[i]);
    uid += b;
  }

  unsigned long now = millis();
  if (uid == lastUID && (now - lastReadAt) < RFID_DEBOUNCE_MS) { lastReadAt = now; return ""; }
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
// estimated = la hora se calculo al sincronizar (lectura hecha sin NTP en este mismo arranque).
int postScan(String uid, String eventId, long epoch, bool estimated, bool offline, String &bodyOut) {
  HTTPClient http;
  String url = String(API_BASE_URL) + "/attendance/register";

  http.begin(secureClient, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-api-key", API_KEY);
  http.addHeader("x-reader-id", READER_ID);
  http.setReuse(false);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setConnectTimeout(4000);   // sin servidor, no se queda colgada la lectura

  StaticJsonDocument<384> doc;
  doc["rfidUid"]  = uid;
  doc["readerId"] = READER_ID;
  doc["eventId"]  = eventId;
  if (epoch > EPOCH_MIN_VALID) {
    doc["eventTime"]   = epoch;
    doc["timeQuality"] = estimated ? "NTP_ESTIMATED" : "NTP";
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
  if (code == 429) return true;   // demasiadas peticiones: se reintenta despues
  return false;
}

// Problema del servidor (no de la tarjeta). Un 404 sin "unknown_card" no viene de ATTENDVO
// (por ejemplo Render con el servicio apagado o mal la direccion): no es "tarjeta no registrada".
bool serverTrouble(int code, const String &body) {
  if (shouldQueue(code)) return true;
  if (code == 404 && body.indexOf("unknown_card") < 0) return true;
  return false;
}

// Respuesta definitiva del servidor sobre ESA lectura: ya se puede sacar de la cola.
// Un 403 por lector desactivado o credencial, un 401 o un 404 que no es de ATTENDVO
// NO son definitivos: la lectura se queda guardada hasta que se arregle la estacion.
bool permanentAnswer(int code, const String &body) {
  if (code == 200 || code == 201 || code == 400 || code == 409) return true;
  if (code == 404) return body.indexOf("unknown_card") >= 0;
  if (code == 403) return body.indexOf("card_blocked") >= 0 || body.indexOf("inactive_student") >= 0;
  return false;
}

// Pantalla despues de guardar una lectura sin enviar. Si no se pudo guardar lo dice claro:
// antes mostraba "Guardado local" aunque la memoria estuviera llena y la lectura se perdia.
void showQueued(bool saved, const char *why) {
  if (saved) {
    lcdMsg(why, "Guardado local");
    beep(1, 150);
  } else {
    lcdShow("MEMORIA LLENA", "NO SE GUARDO", "Avise a coordinacion", why);
    beep(4, 120);
  }
  resultShownAt = millis();
  showingResult = true;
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
      linkMode = true; linkState = "DETECTED"; linkUid = uid;
      lcdShow("TARJETA DETECTADA", "UID: " + uid, "Confirme en la web", "");
      beep(1, 150);
      lastHeartbeat = 0;   // consulta pronto si ya se confirmo
    } else if (result == "time_review") {
      lcdMsg(name, "Hora a revisar");
      beep(2, 80);
    } else if (result == "non_school_day") {
      lcdMsg(name, "Dia sin clases");
      beep(1, 150);
    } else if (result == "attendance_duplicate" || dup) {
      lcdMsg(name, "Ya registrado");
      beep(1, 150);
    } else if (result == "late_arrival" || status == "LATE") {
      lcdMsg(name, "Tarde " + ntpTime());
      beep(2, 80);
    } else {
      lcdMsg(name, "Presente " + ntpTime());
      beep(1, 300);
    }
  } else if (code == 404) {
    String shortUid = uid.length() > 16 ? uid.substring(0, 16) : uid;
    lcdMsg("No registrada", shortUid);
    beep(3, 80);
    Serial.println(">>> UID NO REGISTRADO: " + uid + " <<<");
  } else if (code == 401) {
    lcdMsg("Error estacion", "Clave invalida");
    beep(3, 200);
    Serial.println("[API] 401: la API_KEY no coincide con la de Render / credencial del lector");
  } else if (code == 403) {
    if (result == "card_blocked") {
      lcdMsg("Tarjeta bloqueada", "Ver coordinacion");
    } else if (result == "inactive_student") {
      lcdMsg("Alumno inactivo", "Ver coordinacion");
    } else if (result == "reader_disabled") {
      lcdMsg("Lector apagado", "Activar en web");
    } else {
      lcdMsg("Error estacion", "ID o lector off");
      Serial.println("[API] 403: ID del lector inexistente o lector desactivado (" + result + " " + codeStr + ")");
    }
    beep(3, 200);
  } else if (code == 409) {
    lcdMsg("Tarjeta reasignada", "Ver coordinacion");
    beep(3, 100);
  } else if (code == 429) {
    lcdMsg("Muy rapido", "Espere un poco");
    beep(2, 100);
  } else {
    lcdMsg("Error " + String(code), "Intente de nuevo");
    beep(2, 100);
    Serial.println("[API] respuesta inesperada " + String(code) + " " + result);
  }

  resultShownAt = millis();
  showingResult = true;
}

// ────────────────────────────────────────────────────────────
// COLA OFFLINE (en NVS, sobrevive a reinicios)
// ────────────────────────────────────────────────────────────
bool queuePush(String uid, String eventId, long epoch) {
  if (queueCount >= MAX_QUEUE_SIZE) {
    Serial.println("Cola llena, se descarta el evento");
    return false;
  }

  StaticJsonDocument<192> doc;
  doc["u"] = uid;
  doc["i"] = eventId;
  doc["e"] = epoch;
  if (epoch <= EPOCH_MIN_VALID) {   // sin hora NTP: arranque y segundo de la lectura
    doc["b"] = bootId;
    doc["m"] = uptimeSec();
  }
  String val;
  serializeJson(doc, val);

  String key = "q" + String(queueCount);
  // putString devuelve 0 si la memoria NVS ya no tiene espacio (pasa antes de MAX_QUEUE_SIZE).
  if (nvs.putString(key.c_str(), val) == 0) {
    Serial.println("NVS llena: no se pudo guardar el evento de " + uid);
    return false;
  }
  queueCount++;
  if (nvs.putInt("cnt", queueCount) == 0) {
    queueCount--;
    nvs.remove(key.c_str());
    Serial.println("NVS llena: no se pudo actualizar el contador");
    return false;
  }
  Serial.println("Offline (" + String(queueCount) + "): " + uid);
  return true;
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
// Un evento sale de la cola cuando el servidor da una respuesta definitiva sobre la
// lectura (aunque sea "no registrada"); si no hay respuesta, o es 401/429/5xx, lector
// desactivado o un 404 que no viene de ATTENDVO, se queda.
void syncQueue() {
  if (queueCount == 0) return;
  if (WiFi.status() != WL_CONNECTED) return;

  int done = 0;
  bool allOk = true;

  for (int i = 0; i < queueCount && i < SYNC_BATCH; i++) {
    bool estimated = false;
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
        // Lectura sin hora NTP de ESTE arranque: hora real = ahora - lo que paso desde la lectura.
        // Si la estacion se reinicio despues de la lectura no hay forma de saberla: va sin hora y
        // el servidor la deja en revision (no inventa una hora de ingreso).
        uint32_t b = item["b"] | 0UL;
        uint32_t m = item["m"] | 0UL;
        if (epoch <= EPOCH_MIN_VALID && b != 0 && b == bootId) {
          if (timeSynced() && uptimeSec() >= m) {
            epoch = (long)time(nullptr) - (long)(uptimeSec() - m);
            estimated = true;
          } else if (!timeSynced()) {
            // Se espera a la hora NTP (hasta TIME_WAIT_MS); despues se envia igual.
            if (timeWaitFrom == 0) timeWaitFrom = millis();
            if (millis() - timeWaitFrom < TIME_WAIT_MS) break;
          }
        }
      }
    }

    // Entrada vacia o de formato viejo: se descarta.
    if (uid == "") { done++; continue; }
    if (eventId == "") eventId = newEventId();

    String body = "";
    int code = postScan(uid, eventId, epoch, estimated, true, body);
    if (permanentAnswer(code, body)) {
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
  http.setConnectTimeout(4000);   // sin servidor, no se queda colgada la lectura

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
  if (code == 200) {
    StaticJsonDocument<512> res;
    if (deserializeJson(res, http.getString()) == DeserializationError::Ok) {
      applyLinking(res["linking"]);
    }
  }
  http.end();
  return code;
}

// Aplica la orden de vinculacion que manda el servidor y actualiza la pantalla.
void applyLinking(JsonVariant lk) {
  String prevState = linkState;
  linkSeenAt = millis();
  if (lk.isNull()) {
    if (linkMode) Serial.println("[LINK] fin del modo vinculacion");
    linkMode = false; linkState = ""; linkUid = ""; linkName = "";
    if (!showingResult) lcdIdle();
    return;
  }
  const char *st = lk["state"] | "";
  const char *uid = lk["uid"] | "";
  const char *nm = lk["name"] | "";
  linkState = String(st);
  linkUid = String(uid);
  linkName = foldText(String(nm));
  bool live = (linkState == "ACTIVE" || linkState == "DETECTED");
  if (live && !linkMode) Serial.println("[LINK] modo vinculacion activo");
  linkMode = live;

  // Vinculacion confirmada en la web: en registro continuo la sesion vuelve a ACTIVE con el nombre.
  bool confirmedNow = (linkState == "CONFIRMED") ||
                      (linkState == "ACTIVE" && prevState == "DETECTED" && linkName.length() > 0 && linkName != linkLastName);
  if (confirmedNow && linkName.length() > 0 && linkName != linkLastName) {
    linkLastName = linkName;
    lcdShow("TARJETA VINCULADA", linkName, "Registro correcto", linkState == "CONFIRMED" ? "" : "Siguiente tarjeta");
    beep(2, 60);
    resultShownAt = millis();
    showingResult = true;
    return;
  }
  if (linkState == "CANCELLED" || linkState == "EXPIRED") {
    linkMode = false;
    if (!showingResult) lcdIdle();
    return;
  }
  if (!showingResult) lcdLink();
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
    beep(3, 200);
    delay(2500);
  } else if (code == 403 || code == 404) {
    lcdMsg("Error estacion", "ID lector malo");
    Serial.println("[API] " + String(code) + ": el READER_ID no existe en la web o esta desactivado");
    beep(3, 200);
    delay(2500);
  } else {
    lcdMsg("Sin servidor", "Se reintentara");
    Serial.println("[API] heartbeat sin respuesta: " + String(code));
    delay(1200);
  }
}

// ────────────────────────────────────────────────────────────
// LCD 20x4 (solo reescribe la fila si cambio, sin parpadeo)
// ────────────────────────────────────────────────────────────
void lcdRow(int row, String text) {
  text = foldText(text);
  text.trim();
  if (text.length() > 20) text = text.substring(0, 20);
  int pad = (20 - (int)text.length()) / 2;
  String line = "";
  for (int i = 0; i < pad; i++) line += " ";
  line += text;
  while (line.length() < 20) line += " ";
  if (line == lcdCache[row]) return;
  lcdCache[row] = line;
  lcd.setCursor(0, row);
  lcd.print(line);
}

void lcdShow(String l0, String l1, String l2, String l3) {
  lcdRow(0, l0);
  lcdRow(1, l1);
  lcdRow(2, l2);
  lcdRow(3, l3);
}

// Dos lineas de mensaje con el encabezado ATTENDVO.
void lcdMsg(String l1, String l2) {
  lcdShow("ATTENDVO", l1, l2, "");
}

// Pantalla de espera: hora, WiFi y pendientes.
void lcdIdle() {
  String foot = ntpTime();
  foot += WiFi.status() == WL_CONNECTED ? "  WiFi OK" : "  SIN WIFI";
  if (queueCount > 0) foot += "  P:" + String(queueCount);
  lcdShow("ATTENDVO", "Bienvenido!", "Acerque su tarjeta", foot);
}

// Pantalla del modo vinculacion.
void lcdLink() {
  if (linkState == "DETECTED") {
    lcdShow("TARJETA DETECTADA", "UID: " + linkUid, "Confirme en la web", "");
  } else {
    lcdShow("ATTENDVO", "VINCULACION RFID", "Acerque su carnet", "Esperando...");
  }
}

// ────────────────────────────────────────────────────────────
// BUZZER activo (sin bloqueos; solo hay un tono)
// ────────────────────────────────────────────────────────────
void buzzerWrite(bool on) {
  digitalWrite(BUZZER_PIN, (on == (bool)BUZZER_ACTIVE_HIGH) ? HIGH : LOW);
}

// Pitido corto inmediato (bloqueante, solo ~40 ms) para confirmar la lectura.
void beepNow(int ms) {
  buzzerWrite(true);
  delay(ms);
  buzzerWrite(false);
}

// Patron en segundo plano: 'times' pitidos de 'ms' milisegundos.
void beep(int times, int ms) {
  if (times <= 0) return;
  bzCount = times;
  bzOnMs = ms;
  bzPhase = 1;
  bzT = millis();
  buzzerWrite(true);
}

void buzzerTick() {
  if (bzPhase == 0) return;
  unsigned long now = millis();
  if (bzPhase == 1) {
    if (now - bzT >= (unsigned long)bzOnMs) {
      buzzerWrite(false);
      bzCount--;
      if (bzCount <= 0) { bzPhase = 0; }
      else { bzPhase = 2; bzT = now; }
    }
  } else {
    if (now - bzT >= 90UL) {
      buzzerWrite(true);
      bzPhase = 1;
      bzT = now;
    }
  }
}
