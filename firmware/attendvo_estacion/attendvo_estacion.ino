/*
 * ATTENDVO - Estacion RFID v2.0 (ARCHIVO UNICO) - Beehive International School
 * Placa: NodeMCU ESP-32S V1.1 (38 pines) | PN532 SPI | LCD 20x4 I2C 0x27 (via BSS138) | buzzer activo
 *
 * CONEXIONES (no cambiar):
 *   PN532 (SW1=OFF, SW2=ON): VCC->3V3  GND->GND  SCK->18  MISO->19  MOSI->23  SS->5
 *   BSS138: LV->3V3  HV->5V  GND->GND  LV1->GPIO21  LV2->GPIO22
 *   LCD:    VCC->5V  GND->GND  SDA->HV1  SCL->HV2
 *   Buzzer: S->GPIO27  VCC->3V3  GND->GND
 *
 * BIBLIOTECAS (Library Manager): Adafruit PN532, Adafruit BusIO, LiquidCrystal I2C (Frank de Brabander),
 *   WiFiManager (tzapu), ArduinoJson 7.x.   Placa: ESP32 Dev Module.
 *   Guardalo como attendvo_estacion/attendvo_estacion.ino (la carpeta se llama igual).
 *
 * CONFIGURAR UNA ESTACION SIN TOCAR EL CODIGO (WiFi desde el celular):
 *   - Primera vez, o sin WiFi: la estacion abre la red "ATTENDVO-SETUP" (clave: attendvo123).
 *     Conectate con el celular, se abre la pagina y pones: WiFi, ID de la estacion, clave de la estacion,
 *     servidor y (opcional) UID de la tarjeta maestra. Se guarda aunque se apague.
 *   - Para volver a abrirla: manten el boton BOOT al encender, o escribe W en el Monitor Serie.
 *
 * TARJETA MAESTRA (modo registro):
 *   Pasa la tarjeta maestra -> "MODO REGISTRO". Cada tarjeta nueva que pases NO marca asistencia: se manda a la lista
 *   "UIDs desconocidos" de la web para asignarla al estudiante. Pasa la maestra otra vez (o espera 60 s) para salir.
 *   El UID de la maestra se pone en el portal (o en MASTER_UID_DEFAULT).
 */
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <SPI.h>
#include <Wire.h>
#include <Adafruit_PN532.h>
#include <LiquidCrystal_I2C.h>
#include <LittleFS.h>
#include <time.h>
#include <esp_timer.h>


// ---- Tipos (aqui arriba para que el Arduino IDE los vea antes de generar prototipos) ----
struct Step { uint16_t onMs, offMs; };
struct Cfg { String host, id, key, master; };
namespace Api {
  enum Kind { K_OK, K_AUTH, K_SERVER, K_NO_WIFI, K_DNS, K_TLS, K_TIMEOUT, K_DOWN };
  struct Result {
    Kind kind = K_DOWN; int http = 0; uint32_t ms = 0; bool retryable = false;
    String result, code, name, uid;
  };
  struct Linking { bool present = false; String sessionId, state, mode, uid, name; };
}

// ======================= CONFIGURACION (valores por defecto) =======================
// Todo esto tambien se puede cambiar desde el portal del celular. No subas este archivo con claves reales.
#define FIRMWARE_VERSION     "2.1.1"
#define DEFAULT_API_HOST     "attendio-api.onrender.com"   // sin https://
#define DEFAULT_STATION_ID   "estacion-1"                  // = ID del lector creado en la web (Lectores)
#define DEFAULT_STATION_KEY  ""                            // credencial de la estacion (Lectores > Generar credencial)
#define MASTER_UID_DEFAULT   ""                            // UID de la tarjeta maestra, ej "D0CB8A5F" ("" = sin maestra)
#define PORTAL_NAME          "ATTENDVO-SETUP"
#define PORTAL_PASS          "attendvo123"                 // minimo 8 caracteres
#define API_PORT             443
#define API_BASE_PATH        "/api/v1"
#define GMT_OFFSET_SEC       (-6 * 3600)                   // Guatemala UTC-6, sin horario de verano
#define LCD_I2C_ADDR         0x27
#define SHOW_STUDENT_NAME    1                             // 0 = nunca mostrar nombres
#define BUZZER_ACTIVE_HIGH   1                             // 0 si el modulo suena con LOW

// TLS: 1 = SIN validar el certificado (solo para probar). Antes de dejarlo en el colegio: pon 0 y pega el
// certificado raiz de tu servidor en ROOT_CA (ver firmware/README.md).
#define TLS_INSECURE_TEST    1
static const char ROOT_CA[] PROGMEM = R"EOF_CA(
-----BEGIN CERTIFICATE-----
PEGA_AQUI_EL_CERTIFICADO_RAIZ
-----END CERTIFICATE-----
)EOF_CA";


// Conexiones fisicas definitivas (NodeMCU ESP-32S V1.1 de 38 pines). No cambiar sin consultar.

// PN532 por SPI de hardware (Elechouse V3: SW1 OFF, SW2 ON)
#define PN532_SCK   18
#define PN532_MISO  19
#define PN532_MOSI  23
#define PN532_SS    5

// LCD 20x4 I2C a traves del conversor BSS138 (LV1=GPIO21, LV2=GPIO22)
#define I2C_SDA     21
#define I2C_SCL     22
#define I2C_FREQ_HZ 100000

// Buzzer activo de 3 pines (S/IN)
#define BUZZER_PIN  27

// Pantalla LCD 20x4: texto centrado, sin parpadeo (solo reescribe las filas que cambian).

namespace Display {
  bool begin();                       // false si no responde en la direccion I2C configurada
  void show(const String& l0, const String& l1 = "", const String& l2 = "", const String& l3 = "");
  String fit(String s);               // ASCII, max 20 columnas
}

// Buzzer activo con patrones no bloqueantes (millis). Un buzzer activo solo tiene un tono:
// los patrones se diferencian por numero y duracion de pitidos.

namespace Buzzer {
  void begin();
  void update();            // llamar en cada vuelta de loop()
  void startup();           // 2 cortos
  void ok();                // asistencia confirmada: 2 cortos
  void duplicate();         // 1 corto
  void late();              // corto + largo
  void unknown();           // 3 cortos
  void error();             // 1 largo
  void offlineSaved();      // 2 lentos
  void linked();            // 3 ascendentes en duracion
}

// Lector PN532 por SPI de hardware (Adafruit PN532) con validacion, reintentos y recuperacion.

namespace Rfid {
  enum State { RFID_NOT_STARTED, RFID_READY, RFID_NOT_FOUND, RFID_SAM_ERROR };
  State begin();                         // inicializa; reintenta un numero limitado de veces
  State state();
  uint32_t firmware();                   // 0x32010607 -> chip 0x32, firmware 1.6
  // Lee una tarjeta si hay una presente. Devuelve el UID normalizado (HEX mayusculas) o "".
  String poll(uint16_t timeoutMs = 50);
  // Comprueba que el chip siga respondiendo; si no, intenta reiniciarlo (max 3 intentos).
  bool healthCheck();
  uint32_t errorCount();
}

// Cola offline persistente en LittleFS (sobrevive a reinicios y cortes de energia).
// Una linea por evento: eventId,uid,epoch,calidadHora,intentos
//   calidadHora "NTP": epoch es la hora real (UTC) de la lectura.
//   calidadHora "UP<arranque>": no habia hora NTP; epoch guarda el segundo desde el arranque en que
//   se paso la tarjeta. Al sincronizar en ese mismo arranque, ya con hora NTP, se calcula la hora real.
//   Las lineas viejas "UNSYNCED" (epoch 0) se siguen leyendo igual.

struct QEvent { String eventId, uid, quality; uint32_t epoch = 0; uint16_t attempts = 0; };

namespace OQ {
  bool begin();
  uint32_t count();
  bool push(const QEvent& e);                   // false si no se pudo guardar (memoria llena o error)
  int  peek(QEvent* out, int max);              // lee los primeros eventos sin quitarlos
  bool drop(int n, bool bumpNextAttempts);      // quita los n primeros; opcionalmente suma un intento al siguiente
  void incident(const String& line);            // registro controlado de eventos rechazados definitivamente
  uint32_t incidentCount();
}

static LiquidCrystal_I2C lcd(LCD_I2C_ADDR, 20, 4);
static String cache[4];
static bool ok = false;

// Cambia letras con tilde/enye por ASCII (la pantalla no las dibuja bien) y recorta a 20 columnas.
String Display::fit(String s) {
  static const char* map[][2] = {
    {"\xC3\xA1","a"},{"\xC3\xA9","e"},{"\xC3\xAD","i"},{"\xC3\xB3","o"},{"\xC3\xBA","u"},{"\xC3\xB1","n"},{"\xC3\xBC","u"},
    {"\xC3\x81","A"},{"\xC3\x89","E"},{"\xC3\x8D","I"},{"\xC3\x93","O"},{"\xC3\x9A","U"},{"\xC3\x91","N"},{"\xC3\x9C","U"}};
  for (auto& m : map) s.replace(m[0], m[1]);
  String out;
  for (size_t i = 0; i < s.length(); i++) { char c = s[i]; out += (c >= 32 && c < 127) ? c : '?'; }
  out.trim();
  if (out.length() > 20) out = out.substring(0, 20);
  return out;
}

static String centered(String s) {
  s = Display::fit(s);
  int pad = (20 - (int)s.length()) / 2;
  String line;
  for (int i = 0; i < pad; i++) line += ' ';
  line += s;
  while (line.length() < 20) line += ' ';
  return line;
}

bool Display::begin() {
  Wire.begin(I2C_SDA, I2C_SCL);
  Wire.setClock(I2C_FREQ_HZ);
  Wire.beginTransmission(LCD_I2C_ADDR);
  ok = (Wire.endTransmission() == 0);
  Serial.printf("[LCD] Direccion: 0x%02X %s\n", LCD_I2C_ADDR, ok ? "OK" : "NO RESPONDE");
  if (!ok) return false;
  lcd.init();
  lcd.backlight();
  lcd.clear();
  for (auto& c : cache) c = "";
  return true;
}

void Display::show(const String& l0, const String& l1, const String& l2, const String& l3) {
  if (!ok) return;
  const String* in[4] = {&l0, &l1, &l2, &l3};
  for (int r = 0; r < 4; r++) {
    String line = centered(*in[r]);
    if (line == cache[r]) continue;   // sin cambios: no se reescribe (evita parpadeo)
    lcd.setCursor(0, r);
    lcd.print(line);
    cache[r] = line;
  }
}

static const Step* seq = nullptr;
static uint8_t seqLen = 0, idx = 0;
static bool on = false;
static uint32_t t0 = 0;

static void drive(bool v) { digitalWrite(BUZZER_PIN, (v == (bool)BUZZER_ACTIVE_HIGH) ? HIGH : LOW); }

void Buzzer::begin() { pinMode(BUZZER_PIN, OUTPUT); drive(false); }

static void play(const Step* s, uint8_t n) { seq = s; seqLen = n; idx = 0; on = true; t0 = millis(); drive(true); }

void Buzzer::update() {
  if (!seq) return;
  uint32_t now = millis();
  if (on) {
    if (now - t0 >= seq[idx].onMs) { drive(false); on = false; t0 = now; if (seq[idx].offMs == 0 && idx + 1 >= seqLen) seq = nullptr; }
  } else if (now - t0 >= seq[idx].offMs) {
    if (++idx >= seqLen) { seq = nullptr; return; }
    on = true; t0 = now; drive(true);
  }
}

static const Step P_2SHORT[] = {{80, 80}, {80, 0}};
static const Step P_1SHORT[] = {{80, 0}};
static const Step P_LATE[]   = {{80, 80}, {300, 0}};
static const Step P_3SHORT[] = {{70, 70}, {70, 70}, {70, 0}};
static const Step P_LONG[]  = {{700, 0}};
static const Step P_SLOW[]  = {{200, 250}, {200, 0}};
static const Step P_LINK[]  = {{60, 80}, {120, 80}, {220, 0}};

void Buzzer::startup()      { play(P_2SHORT, 2); }
void Buzzer::ok()           { play(P_2SHORT, 2); }
void Buzzer::duplicate()    { play(P_1SHORT, 1); }
void Buzzer::late()         { play(P_LATE, 2); }
void Buzzer::unknown()      { play(P_3SHORT, 3); }
void Buzzer::error()        { play(P_LONG, 1); }
void Buzzer::offlineSaved() { play(P_SLOW, 2); }
void Buzzer::linked()       { play(P_LINK, 3); }

static Adafruit_PN532 nfc(PN532_SS);   // SPI de hardware (igual que la prueba fisica exitosa)
static Rfid::State st = Rfid::RFID_NOT_STARTED;
static uint32_t fw = 0, errors = 0;

static Rfid::State init1() {
  pinMode(PN532_SS, OUTPUT);
  digitalWrite(PN532_SS, HIGH);
  SPI.begin(PN532_SCK, PN532_MISO, PN532_MOSI, PN532_SS);
  delay(500);
  nfc.begin();
  delay(500);
  fw = nfc.getFirmwareVersion();
  if (!fw) { Serial.println("[RFID] PN532 no detectado"); return Rfid::RFID_NOT_FOUND; }
  Serial.printf("[RFID] Respuesta HEX: 0x%08X  Chip: 0x%02X  Firmware: %u.%u\n", fw, (fw >> 24) & 0xFF, (fw >> 16) & 0xFF, (fw >> 8) & 0xFF);
  delay(300);
  bool sam = nfc.SAMConfig();
  delay(300);
  bool retries = nfc.setPassiveActivationRetries(0x02);
  Serial.println(sam ? "[RFID] SAMConfig OK" : "[RFID] SAMConfig ERROR");
  Serial.println(retries ? "[RFID] Reintentos OK" : "[RFID] Reintentos ERROR");
  return sam ? Rfid::RFID_READY : Rfid::RFID_SAM_ERROR;
}

Rfid::State Rfid::begin() {
  for (int i = 1; i <= 3; i++) {
    st = init1();
    if (st == RFID_READY) break;
    Serial.printf("[RFID] intento %d/3 fallido\n", i);
    delay(300);
  }
  return st;
}
Rfid::State Rfid::state() { return st; }
uint32_t Rfid::firmware() { return fw; }
uint32_t Rfid::errorCount() { return errors; }

// UID -> HEX en mayusculas, con ceros iniciales (cada byte = 2 digitos). Soporta 4, 7 o 10 bytes.
String Rfid::poll(uint16_t timeoutMs) {
  if (st != RFID_READY) return "";
  uint8_t uid[10]; uint8_t len = 0;
  if (!nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &len, timeoutMs)) return "";
  if (len != 4 && len != 7 && len != 10) { errors++; return ""; }
  String s;
  char b[3];
  for (uint8_t i = 0; i < len; i++) { snprintf(b, sizeof(b), "%02X", uid[i]); s += b; }
  return s;
}

bool Rfid::healthCheck() {
  if (nfc.getFirmwareVersion()) return true;
  errors++;
  Serial.println("[RFID] El PN532 no responde, reiniciando...");
  st = Rfid::RFID_NOT_STARTED;
  return begin() == Rfid::RFID_READY;
}

static const char* QF = "/queue.log";
static const char* TMP = "/queue.tmp";
static const char* IF_ = "/incidents.log";
static const uint32_t MAX_EVENTS = 3000;        // ~150 KB; sobra espacio en la particion por defecto
static const uint32_t MAX_INCIDENT_BYTES = 32768;
static uint32_t n = 0, inc = 0;

static bool parse(const String& l, QEvent& e) {
  int a = l.indexOf(','), b = l.indexOf(',', a + 1), c = l.indexOf(',', b + 1), d = l.indexOf(',', c + 1);
  if (a < 1 || b < 0 || c < 0 || d < 0) return false;
  e.eventId = l.substring(0, a); e.uid = l.substring(a + 1, b);
  e.epoch = (uint32_t)l.substring(b + 1, c).toInt(); e.quality = l.substring(c + 1, d);
  e.attempts = (uint16_t)l.substring(d + 1).toInt();
  return true;
}
static String fmt(const QEvent& e) { return e.eventId + "," + e.uid + "," + String(e.epoch) + "," + e.quality + "," + String(e.attempts); }

bool OQ::begin() {
  if (!LittleFS.begin(true)) { Serial.println("[COLA] LittleFS no inicio"); return false; }   // true = formatea solo si esta vacio/danado
  n = 0;
  // Si se fue la luz en medio de OQ::drop (despues de borrar la cola y antes de renombrar la
  // copia), la cola completa quedo en TMP: se recupera. Si existen las dos, la original esta
  // intacta y TMP es una copia a medias.
  if (!LittleFS.exists(QF) && LittleFS.exists(TMP)) { LittleFS.rename(TMP, QF); Serial.println("[COLA] recuperada tras corte de luz"); }
  else if (LittleFS.exists(TMP)) LittleFS.remove(TMP);
  File f = LittleFS.open(QF, "r");
  if (f) { while (f.available()) { String l = f.readStringUntil('\n'); l.trim(); if (l.length()) n++; } f.close(); }
  File g = LittleFS.open(IF_, "r");
  if (g) { while (g.available()) { g.readStringUntil('\n'); inc++; } g.close(); }
  Serial.printf("[COLA] pendientes: %u, incidencias: %u\n", n, inc);
  return true;
}
uint32_t OQ::count() { return n; }
uint32_t OQ::incidentCount() { return inc; }

bool OQ::push(const QEvent& e) {
  if (n >= MAX_EVENTS) { Serial.println("[COLA] LLENA (limite de eventos)"); return false; }
  if (LittleFS.totalBytes() - LittleFS.usedBytes() < 8192) { Serial.println("[COLA] LLENA (sin espacio)"); return false; }
  File f = LittleFS.open(QF, "a");
  if (!f) return false;
  String line = fmt(e) + "\n";
  size_t w = f.print(line);
  f.close();
  if (w != line.length()) return false;      // no afirmar que se guardo si la escritura fue parcial
  n++;
  return true;
}

int OQ::peek(QEvent* out, int max) {
  File f = LittleFS.open(QF, "r");
  if (!f) return 0;
  int k = 0;
  while (f.available() && k < max) {
    String l = f.readStringUntil('\n'); l.trim();
    if (l.length() && parse(l, out[k])) k++;
  }
  f.close();
  return k;
}

bool OQ::drop(int drop_n, bool bump) {
  if (drop_n <= 0 && !bump) return true;
  File in = LittleFS.open(QF, "r");
  if (!in) return false;
  File out = LittleFS.open(TMP, "w");
  if (!out) { in.close(); return false; }
  int i = 0; uint32_t kept = 0; bool ok = true;
  while (in.available()) {
    String l = in.readStringUntil('\n'); l.trim();
    if (!l.length()) continue;
    if (i++ < drop_n) continue;
    if (bump && i == drop_n + 1) { QEvent e; if (parse(l, e)) { e.attempts++; l = fmt(e); } }
    String w = l + "\n";
    if (out.print(w) != w.length()) ok = false;
    kept++;
  }
  in.close(); out.close();
  if (!ok) { LittleFS.remove(TMP); return false; }       // la cola original queda intacta
  LittleFS.remove(QF);
  LittleFS.rename(TMP, QF);
  n = kept;
  return true;
}

void OQ::incident(const String& line) {
  File f = LittleFS.open(IF_, "a");
  if (!f) return;
  if (f.size() < MAX_INCIDENT_BYTES) { f.println(line); inc++; }
  f.close();
}
// ======================= CONFIG EN MEMORIA PERSISTENTE =======================
static Cfg cfg;
static Preferences prefs;
static uint32_t bootCount = 0, seqNo = 0;

static void loadCfg() {
  prefs.begin("attendvo", true);
  cfg.host = prefs.getString("host", DEFAULT_API_HOST);
  cfg.id = prefs.getString("id", DEFAULT_STATION_ID);
  cfg.key = prefs.getString("key", DEFAULT_STATION_KEY);
  cfg.master = prefs.getString("master", MASTER_UID_DEFAULT);
  prefs.end();
}
static void saveCfg() {
  prefs.begin("attendvo", false);
  prefs.putString("host", cfg.host); prefs.putString("id", cfg.id);
  prefs.putString("key", cfg.key); prefs.putString("master", cfg.master);
  prefs.end();
}

// ======================= API =======================

static WiFiClientSecure tls;
static HTTPClient http;
static bool tlsReady = false, timeStarted = false, ntpOk = false;

static String apiUrl(const String& path) { return String("https://") + cfg.host + ":" + API_PORT + API_BASE_PATH + path; }
static bool wifiUp() { return WiFi.status() == WL_CONNECTED; }
static void startTime() { if (!timeStarted) { configTime(GMT_OFFSET_SEC, 0, "pool.ntp.org", "time.google.com"); timeStarted = true; } }
static bool timeReliable() { if (!ntpOk && time(nullptr) > 1700000000) ntpOk = true; return ntpOk; }
// Segundos desde el arranque. A diferencia de millis(), no se desborda a los 49 dias.
static uint32_t uptimeSec() { return (uint32_t)(esp_timer_get_time() / 1000000LL); }
// Lectura de ESTE arranque guardada sin hora NTP (su hora real todavia se puede calcular).
static bool fromThisBootWithoutTime(const QEvent& e) { return e.quality == "UP" + String(bootCount); }

static const char* kindName(Api::Kind k) {
  switch (k) { case Api::K_OK: return "ok"; case Api::K_AUTH: return "auth"; case Api::K_SERVER: return "servidor"; case Api::K_NO_WIFI: return "sin_wifi";
    case Api::K_DNS: return "dns"; case Api::K_TLS: return "tls"; case Api::K_TIMEOUT: return "timeout"; default: return "servidor_caido"; }
}

static void prepareTls() {
  if (tlsReady) return;
#if TLS_INSECURE_TEST
  tls.setInsecure();
  Serial.println("[TLS] ATENCION: certificado SIN validar (TLS_INSECURE_TEST=1). Solo para pruebas.");
#else
  tls.setCACert(ROOT_CA);
#endif
  tlsReady = true;
}

// Clasifica el error de transporte (codigo negativo de HTTPClient) por su causa real.
static Api::Kind transportKind(int code) {
  if (!wifiUp()) return Api::K_NO_WIFI;
  if (code == HTTPC_ERROR_READ_TIMEOUT) return Api::K_TIMEOUT;
  char buf[100]; int e = tls.lastError(buf, sizeof(buf));
  if (e != 0) { Serial.printf("[TLS] error %d: %s\n", e, buf); return Api::K_TLS; }
  IPAddress ip;
  if (!WiFi.hostByName(cfg.host.c_str(), ip)) return Api::K_DNS;
  return Api::K_DOWN;
}

// Conexion HTTPS que se reutiliza entre llamadas (keep-alive): evita repetir el saludo TLS en cada tarjeta.
static int post(const String& path, const String& body, String& payload, uint16_t timeoutMs) {
  prepareTls();
  http.setReuse(true);
  http.setConnectTimeout(3000);
  http.setTimeout(timeoutMs);
  if (!http.begin(tls, apiUrl(path))) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-api-key", cfg.key);
  http.addHeader("x-reader-id", cfg.id);
  int code = http.POST(body);
  if (code > 0) payload = http.getString();
  http.end();
  return code;
}

static Api::Result apiScan(const QEvent& ev, bool offline) {
  Api::Result r;
  uint32_t t0 = millis();
  if (!wifiUp()) { r.kind = Api::K_NO_WIFI; return r; }
  JsonDocument d;
  d["rfidUid"] = ev.uid; d["readerId"] = cfg.id; d["eventId"] = ev.eventId;
  if (ev.quality.startsWith("UP")) {
    // Lectura hecha sin hora NTP. Si ya hay hora y la estacion no se ha reiniciado desde la lectura,
    // la hora real es la de ahora menos lo que paso desde entonces. Si se reinicio, no se puede saber:
    // se envia sin hora y el servidor la deja en revision (no inventa una hora de ingreso).
    uint32_t up = uptimeSec();
    if (offline && timeReliable() && fromThisBootWithoutTime(ev) && up >= ev.epoch) {
      d["eventTime"] = (uint32_t)time(nullptr) - (up - ev.epoch);
      d["timeQuality"] = "NTP_ESTIMATED";
    } else {
      d["timeQuality"] = "UNSYNCED";
    }
  } else {
    if (ev.epoch > 0) d["eventTime"] = ev.epoch;
    d["timeQuality"] = ev.quality;
  }
  d["offline"] = offline;
  String body; serializeJson(d, body);
  String payload;
  int code = post("/attendance/register", body, payload, offline ? 6000 : 4000);
  r.ms = millis() - t0; r.http = code;
  if (code <= 0) { r.kind = transportKind(code); return r; }

  JsonDocument filter;
  filter["result"] = true; filter["code"] = true; filter["retryable"] = true; filter["uid"] = true; filter["studentName"] = true;
  filter["status"] = true; filter["duplicate"] = true;
  filter["student"]["firstName"] = true; filter["student"]["lastName"] = true;
  JsonDocument doc;
  if (deserializeJson(doc, payload, DeserializationOption::Filter(filter))) { r.kind = (code >= 500) ? Api::K_SERVER : Api::K_DOWN; r.retryable = true; return r; }
  r.result = doc["result"] | ""; r.code = doc["code"] | ""; r.uid = doc["uid"] | "";
  r.name = doc["studentName"] | "";
  if (!r.name.length()) { String f = doc["student"]["firstName"] | ""; String l = doc["student"]["lastName"] | ""; r.name = f + " " + l; r.name.trim(); }
  r.retryable = doc["retryable"] | (code >= 500 || code == 429);

  // Servidor viejo (sin campo "result"): se deduce del codigo HTTP.
  if (!r.result.length()) {
    String st = doc["status"] | ""; bool dup = doc["duplicate"] | false;
    if (code == 200) r.result = dup ? "attendance_duplicate" : (st == "LATE" ? "late_arrival" : "attendance_registered");
    else if (code == 404) r.result = "unknown_card";
    else if (code == 403) r.result = (r.code == "INACTIVE_STUDENT") ? "inactive_student" : (r.code == "CARD_BLOCKED" ? "card_blocked" : "");
    else if (code == 400) r.result = "invalid_event";
  }
  if (code == 401 || r.result == "auth_error" || r.code == "READER_DISABLED" || r.code == "READER_UNREGISTERED") { r.kind = Api::K_AUTH; return r; }
  if (code == 429 || code >= 500 || r.retryable) { r.kind = Api::K_SERVER; return r; }
  r.kind = r.result.length() ? Api::K_OK : Api::K_DOWN;
  return r;
}

// Modo registro: manda el UID a "UIDs desconocidos" sin registrar asistencia.
static Api::Result apiCapture(const String& uid) {
  Api::Result r; uint32_t t0 = millis();
  if (!wifiUp()) { r.kind = Api::K_NO_WIFI; return r; }
  JsonDocument d; d["rfidUid"] = uid; String body; serializeJson(d, body);
  String payload;
  int code = post(String("/readers/") + cfg.id + "/capture", body, payload, 4000);
  r.ms = millis() - t0; r.http = code;
  if (code <= 0) { r.kind = transportKind(code); return r; }
  JsonDocument filter; filter["result"] = true; filter["code"] = true; JsonDocument doc;
  deserializeJson(doc, payload, DeserializationOption::Filter(filter));
  r.result = doc["result"] | ""; r.code = doc["code"] | "";
  if (code == 404 && !r.result.length()) { r.result = "server_old"; r.kind = Api::K_OK; return r; }   // servidor sin /capture
  if (code == 401 || r.code.startsWith("READER_")) { r.kind = Api::K_AUTH; return r; }
  r.kind = (code >= 500 || code == 429) ? Api::K_SERVER : (r.result.length() ? Api::K_OK : Api::K_DOWN);
  return r;
}

static bool apiHeartbeat(Api::Linking& link, uint32_t pending, bool synced, const String& lastError, uint32_t latencyMs) {
  if (!wifiUp()) return false;
  JsonDocument d;
  d["firmwareVersion"] = FIRMWARE_VERSION; d["wifiRssi"] = WiFi.RSSI(); d["pendingEvents"] = pending; d["latencyMs"] = latencyMs;
  if (synced) d["synced"] = true;
  if (lastError.length()) d["lastError"] = lastError;
  d["ipAddress"] = WiFi.localIP().toString();
  String body; serializeJson(d, body);
  String payload;
  int code = post(String("/readers/") + cfg.id + "/heartbeat", body, payload, 4000);
  if (code != 200) return false;
  JsonDocument filter; filter["linking"] = true; JsonDocument doc;
  if (deserializeJson(doc, payload, DeserializationOption::Filter(filter))) return false;
  JsonObject l = doc["linking"];
  link = Api::Linking();
  if (!l.isNull()) { link.present = true; link.sessionId = l["sessionId"] | ""; link.state = l["state"] | ""; link.mode = l["mode"] | ""; link.uid = l["uid"] | ""; link.name = l["name"] | ""; }
  return true;
}

// ======================= WIFI (portal en el celular) =======================
static WiFiManager wm;
static WiFiManagerParameter *pHost, *pId, *pKey, *pMaster;

static String cleanUid(String m) { m.trim(); m.toUpperCase(); m.replace(":", ""); m.replace(" ", ""); m.replace("-", ""); return m; }
static void onSaveParams() {
  String h = pHost->getValue(); h.trim(); h.replace("https://", ""); h.replace("http://", ""); while (h.endsWith("/")) h.remove(h.length() - 1);
  if (h.length()) cfg.host = h;
  String i = pId->getValue(); i.trim(); if (i.length()) cfg.id = i;
  String k = pKey->getValue(); k.trim(); if (k.length()) cfg.key = k;          // vacio = no cambiar
  String m = pMaster->getValue(); m.trim();
  if (m == "-") cfg.master = ""; else if (m.length()) cfg.master = cleanUid(m);   // "-" = quitar la maestra
  saveCfg();
  Serial.println("[CFG] guardada desde el portal");
}
static void setupWifi(bool forcePortal) {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);                          // sin ahorro de energia WiFi: mucha menos latencia
  WiFi.setAutoReconnect(true);
  pHost = new WiFiManagerParameter("host", "Servidor (sin https://)", cfg.host.c_str(), 60);
  pId = new WiFiManagerParameter("id", "ID de la estacion (igual al de la web)", cfg.id.c_str(), 30);
  pKey = new WiFiManagerParameter("key", "Clave de la estacion (vacio = no cambiar)", "", 70);
  pMaster = new WiFiManagerParameter("master", "UID tarjeta maestra (vacio = sin cambio, - = quitar)", cfg.master.c_str(), 24);
  wm.addParameter(pHost); wm.addParameter(pId); wm.addParameter(pKey); wm.addParameter(pMaster);
  wm.setSaveParamsCallback(onSaveParams);
  wm.setSaveConfigCallback(onSaveParams);
  wm.setConfigPortalBlocking(false);             // el portal NO bloquea: la estacion sigue leyendo tarjetas
  wm.setConnectTimeout(10);
  wm.setConfigPortalTimeout(180);
  wm.setTitle("ATTENDVO");
  if (forcePortal) wm.startConfigPortal(PORTAL_NAME, PORTAL_PASS);
  else wm.autoConnect(PORTAL_NAME, PORTAL_PASS);
}
static void keepWifi() {
  static uint32_t last = 0;
  if (wm.getConfigPortalActive()) { wm.process(); return; }
  if (wifiUp() || millis() - last < 10000) return;
  last = millis(); WiFi.reconnect();
}

// ======================= PANTALLAS =======================
static const uint32_t REARM_MS = 1000, HOLD_MS = 2500, HB_NORMAL_MS = 10000, HB_LINK_MS = 2000, CAPTURE_MS = 60000;
static const int SYNC_BATCH = 5;
static String lastUid;
static uint32_t lastReadMs = 0, lastCardMs = 0, holdUntil = 0, lastHb = 0, lastHealth = 0, nextSync = 0, syncFails = 0, lastLatency = 0;
static uint32_t timeWaitFrom = 0;
static const uint32_t TIME_WAIT_MS = 300000UL;   // espera maxima de la hora NTP antes de enviar lecturas sin hora
static bool linkMode = false, syncedFlag = false, rfidErrShown = false;
static uint32_t linkSeenAt = 0;   // ultima vez que el servidor confirmo el modo vinculacion
static bool captureMode = false; static uint32_t captureUntil = 0, captured = 0;
static String linkUid, announced, lastError;

static void idleScreen() {
  if (Rfid::state() != Rfid::RFID_READY) { Display::show("      ATTENDVO", "ERROR LECTOR RFID", "Reiniciando...", "Avise a TI"); return; }
  if (captureMode) { Display::show("MODO REGISTRO", "Pase cada tarjeta", "Leidas: " + String(captured), "Maestra = salir"); return; }
  if (linkMode) {
    if (linkUid.length()) Display::show("TARJETA DETECTADA", "UID: " + linkUid, "Confirme en la web", "");
    else Display::show("VINCULACION RFID", "Acerque la tarjeta", "Esperando...", "");
    return;
  }
  if (wm.getConfigPortalActive() && !wifiUp()) { Display::show("CONFIGURAR WIFI", "Red: " PORTAL_NAME, "Clave: " PORTAL_PASS, "Abra 192.168.4.1"); return; }
  uint32_t pend = OQ::count();
  String l3 = pend ? ("Pendientes: " + String(pend)) : "Bienvenido";
  if (!wifiUp()) Display::show("ATTENDVO", "SIN CONEXION", "Escanee su carnet", l3);
  else Display::show("ATTENDVO", "Sistema en linea", "Escanee su carnet", l3);
}
static void hold(const String& a, const String& b, const String& c, const String& d) { Display::show(a, b, c, d); holdUntil = millis() + HOLD_MS; }
static void hold(const String& a, const String& b, const String& c) { hold(a, b, c, String("")); }
static void hold(const String& a, const String& b) { hold(a, b, String(""), String("")); }
static String shownName(const String& n) {
#if SHOW_STUDENT_NAME
  return n;
#else
  (void)n; return "";
#endif
}

static void showResult(const Api::Result& r) {
  const String& s = r.result;
  if (s == "attendance_registered")      { hold("ASISTENCIA GUARDADA", "Bienvenido/a", shownName(r.name), "Registro correcto"); Buzzer::ok(); }
  else if (s == "late_arrival")          { hold("LLEGADA TARDE", "Registro guardado", shownName(r.name)); Buzzer::late(); }
  else if (s == "attendance_duplicate")  { hold("ASISTENCIA PREVIA", "Ya fue registrado", "Puede continuar"); Buzzer::duplicate(); }
  else if (s == "non_school_day")        { hold("ATTENDVO", "DIA NO ESCOLAR", "No requiere registro"); Buzzer::duplicate(); }
  else if (s == "unknown_card")          { hold("TARJETA DESCONOCIDA", "No esta registrada", "Ir a coordinacion"); Buzzer::unknown(); }
  else if (s == "card_blocked")          { hold("TARJETA BLOQUEADA", "Acceso restringido", "Ir a coordinacion"); Buzzer::unknown(); }
  else if (s == "inactive_student")      { hold("TARJETA NO VALIDA", "Acceso restringido", "Ir a coordinacion"); Buzzer::unknown(); }
  else if (s == "link_detected")         { linkMode = true; linkSeenAt = millis(); linkUid = r.uid; idleScreen(); Buzzer::duplicate(); }
  else if (s == "time_review")           { hold("REGISTRO RECIBIDO", "Pendiente de revision"); Buzzer::duplicate(); }
  else                                   { hold("ERROR", "Respuesta no valida", "Avise a TI"); Buzzer::error(); lastError = "resultado:" + s; }
}

// ======================= TARJETAS =======================
static void setCapture(bool on) {
  captureMode = on; captureUntil = millis() + CAPTURE_MS;
  if (on) captured = 0;
  if (on) { Buzzer::linked(); Serial.println("[MAESTRA] modo registro ON"); }
  else { Buzzer::duplicate(); Serial.println("[MAESTRA] modo registro OFF"); hold("MODO REGISTRO", "Terminado", "Leidas: " + String(captured)); }
  idleScreen();
}

static void handleCapture(const String& uid) {
  Display::show("MODO REGISTRO", "Leyendo...", "UID: " + uid, "");
  Api::Result r = apiCapture(uid);
  captureUntil = millis() + CAPTURE_MS;
  if (r.kind == Api::K_OK && r.result == "captured") { captured++; hold("TARJETA LEIDA", "UID: " + uid, "Asignela en la web", "Leidas: " + String(captured)); Buzzer::ok(); }
  else if (r.kind == Api::K_OK && r.result == "card_in_use") { hold("YA TIENE DUENO", "UID: " + uid, "No se registro"); Buzzer::duplicate(); }
  else if (r.kind == Api::K_OK && r.result == "server_old") { hold("ACTUALICE EL", "SERVIDOR", "Falta modo registro"); Buzzer::error(); }
  else if (r.kind == Api::K_AUTH) { hold("ERROR DE ESTACION", "Revise la clave", "Avise a TI"); Buzzer::error(); }
  else { hold("SIN CONEXION", "No se guardo", "Intente de nuevo"); Buzzer::error(); }
  captureMode = true;      // el aviso temporal no cierra el modo; idleScreen lo vuelve a dibujar
}

static void handleCard(const String& uid) {
  QEvent ev;
  ev.eventId = cfg.id + "-" + String(bootCount) + "-" + String(seqNo++);
  ev.uid = uid;
  bool good = timeReliable();
  // Sin hora confiable NO se inventa hora de ingreso: se guarda el segundo de arranque de la lectura
  // para calcular la hora real cuando llegue la hora NTP (ver apiScan).
  ev.epoch = good ? (uint32_t)time(nullptr) : uptimeSec();
  ev.quality = good ? "NTP" : "UP" + String(bootCount);
  Serial.printf("[SCAN] %s (%s)\n", uid.c_str(), ev.eventId.c_str());

  Display::show("", "Leyendo...", "", "");           // respuesta visual inmediata (se actualiza al llegar el resultado)
  Api::Result r = apiScan(ev, false);
  lastLatency = r.ms;
  Serial.printf("[API] %s http=%d result=%s %ums\n", kindName(r.kind), r.http, r.result.c_str(), r.ms);

  if (r.kind == Api::K_OK) { showResult(r); return; }
  lastError = String(kindName(r.kind)) + ":" + String(r.http);
  if (linkMode) { hold("ERROR", "No se pudo leer", "Intente de nuevo"); Buzzer::error(); return; }

  // Error temporal o sin conexion: se guarda en local (y SOLO se dice si de verdad se guardo).
  if (!OQ::push(ev)) { hold("MEMORIA LLENA", "NO SE GUARDO", "Avise a TI"); Buzzer::error(); return; }
  switch (r.kind) {
    case Api::K_NO_WIFI: case Api::K_DOWN: case Api::K_TIMEOUT: hold("SIN CONEXION", "Guardado en local", "Pend. sincronizar"); Buzzer::offlineSaved(); break;
    case Api::K_DNS: case Api::K_TLS: hold("ERROR DE CONEXION", "Guardado en local", "Pend. sincronizar"); Buzzer::offlineSaved(); break;
    case Api::K_AUTH: hold("ERROR DE ESTACION", "Registro pendiente", "Avise a TI"); Buzzer::error(); break;
    default: hold("ERROR DEL SERVIDOR", "Registro pendiente", "Reintentando..."); Buzzer::offlineSaved(); break;
  }
}

// ======================= SINCRONIZACION =======================
static void trySync() {
  // (int32_t)(a - b) < 0 compara bien aunque millis() se desborde a los 49 dias encendida
  if (!wifiUp() || OQ::count() == 0 || (int32_t)(millis() - nextSync) < 0 || linkMode || captureMode) return;
  QEvent batch[SYNC_BATCH];
  int n = OQ::peek(batch, SYNC_BATCH);
  int done = 0; bool stop = false, waitTime = false;
  for (int i = 0; i < n && !stop; i++) {
    // Lectura de este arranque sin hora: se espera a la hora NTP (hasta TIME_WAIT_MS con WiFi) para
    // poder mandar la hora real. Pasado ese plazo se envia igual y queda en revision en la web.
    if (fromThisBootWithoutTime(batch[i]) && !timeReliable()) {
      if (!timeWaitFrom) timeWaitFrom = millis();
      if (millis() - timeWaitFrom < TIME_WAIT_MS) { waitTime = true; break; }
    }
    Api::Result r = apiScan(batch[i], true);
    if (r.kind == Api::K_OK) {
      bool accepted = (r.result == "attendance_registered" || r.result == "late_arrival" || r.result == "attendance_duplicate" || r.result == "non_school_day" || r.result == "time_review");
      if (!accepted) OQ::incident(batch[i].eventId + "," + batch[i].uid + "," + r.result);
      done++;
    } else { stop = true; lastError = String("sync:") + kindName(r.kind) + ":" + String(r.http); }
  }
  if (done > 0 || stop) { if (!OQ::drop(done, stop)) { lastError = "cola:no se pudo actualizar"; stop = true; } }
  if (stop) { syncFails++; nextSync = millis() + (syncFails >= 4 ? 60000UL : (5000UL << syncFails)); }
  else { syncFails = 0; nextSync = millis() + (waitTime ? 5000UL : 300UL); if (done > 0) syncedFlag = true; }
}

// ======================= HEARTBEAT / VINCULACION DESDE LA WEB =======================
static void doHeartbeat() {
  Api::Linking l;
  if (!apiHeartbeat(l, OQ::count(), syncedFlag, lastError, lastLatency)) return;
  syncedFlag = false; lastError = "";
  if (l.present && (l.state == "ACTIVE" || l.state == "DETECTED")) {
    linkMode = true; linkSeenAt = millis(); linkUid = (l.state == "DETECTED") ? l.uid : "";
    String key = l.sessionId + ":" + l.name;
    if (l.mode == "CONTINUOUS" && l.name.length() && announced != key) { announced = key; hold("TARJETA VINCULADA", l.name, "Siguiente tarjeta"); Buzzer::linked(); }
  } else {
    if (l.present && l.state == "CONFIRMED" && announced != l.sessionId + ":done") { announced = l.sessionId + ":done"; hold("TARJETA VINCULADA", l.name, "Registro correcto"); Buzzer::linked(); }
    linkMode = false; linkUid = "";
  }
}

static void printStatus() {
  Serial.printf("[ESTADO] id=%s host=%s fw=%s wifi=%d rssi=%d hora=%s pendientes=%u incidencias=%u rfid=%d maestra=%s modoReg=%d heap=%u\n",
    cfg.id.c_str(), cfg.host.c_str(), FIRMWARE_VERSION, wifiUp(), WiFi.RSSI(), timeReliable() ? "NTP" : "SIN_HORA", OQ::count(), OQ::incidentCount(),
    (int)Rfid::state(), cfg.master.length() ? cfg.master.c_str() : "(ninguna)", captureMode, ESP.getFreeHeap());
}

// ======================= setup / loop =======================
void setup() {
  Serial.begin(115200);
  delay(200);
  loadCfg();
  Serial.printf("\n=== ATTENDVO estacion %s fw %s ===\n", cfg.id.c_str(), FIRMWARE_VERSION);

  Rfid::begin();                       // PN532 primero, antes de pantalla/WiFi/buzzer
  Buzzer::begin();
  if (!Display::begin()) Serial.println("[LCD] sin pantalla: sigue funcionando con buzzer y serial");
  Display::show("      ATTENDVO", "Beehive School", "Iniciando sistema", "Espere...");

  OQ::begin();
  prefs.begin("attendvo", false);
  bootCount = prefs.getUInt("boot", 0) + 1;      // eventId unico aunque el contador en RAM se reinicie
  prefs.putUInt("boot", bootCount);
  prefs.end();

  // BOOT presionado al encender = abrir el portal de configuracion
  pinMode(0, INPUT_PULLUP);
  Display::show("      ATTENDVO", "Mantenga BOOT para", "configurar el WiFi", "");
  uint32_t t0 = millis(); bool forcePortal = false;
  while (millis() - t0 < 1500) { if (digitalRead(0) == LOW) { forcePortal = true; break; } delay(20); }

  Display::show("      ATTENDVO", "Conectando WiFi", "Espere...", "");
  setupWifi(forcePortal);
  uint32_t w0 = millis();
  while (!wifiUp() && !wm.getConfigPortalActive() && millis() - w0 < 12000) delay(100);
  if (wifiUp()) { Serial.printf("[WIFI] OK %s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI()); startTime(); }
  else Serial.println("[WIFI] sin conexion (portal o reintento en segundo plano)");
  Buzzer::startup();
  idleScreen();
}

void loop() {
  uint32_t now = millis();
  Buzzer::update();
  keepWifi();
  if (wifiUp()) startTime();
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 'S' || c == 's') printStatus();
    if (c == 'W' || c == 'w') { Serial.println("[CFG] abriendo portal"); wm.startConfigPortal(PORTAL_NAME, PORTAL_PASS); }
  }

  // 1) Tarjeta (prioridad maxima)
  String uid = Rfid::poll(40);
  if (uid.length()) {
    bool same = (uid == lastUid) && (now - lastReadMs < REARM_MS);
    lastReadMs = now;
    if (!same) {
      lastUid = uid; lastCardMs = now;
      if (cfg.master.length() && uid == cfg.master) setCapture(!captureMode);
      else if (captureMode) handleCapture(uid);
      else handleCard(uid);
    }
    return;
  }
  if (lastUid.length() && now - lastReadMs >= REARM_MS) lastUid = "";

  if (captureMode && (int32_t)(now - captureUntil) > 0) setCapture(false);
  // Si el servidor deja de contestar en modo vinculacion, a los 60 s se vuelve al modo normal:
  // antes la estacion se quedaba en "VINCULACION" y no enviaba las asistencias pendientes.
  if (linkMode && now - linkSeenAt > 60000UL) { linkMode = false; linkUid = ""; Serial.println("[VINC] sin noticias del servidor: modo normal"); }
  bool quiet = now - lastCardMs > 1500;

  // 2) Salud del PN532
  if (quiet && now - lastHealth > 30000) {
    lastHealth = now;
    bool ok = Rfid::healthCheck();
    if (!ok && !rfidErrShown) { rfidErrShown = true; lastError = "pn532"; Buzzer::error(); }
    if (ok) rfidErrShown = false;
  }
  // 3) Heartbeat (tambien mantiene viva la conexion HTTPS y despierta a Render)
  if (quiet && now - lastHb > (linkMode ? HB_LINK_MS : HB_NORMAL_MS)) { lastHb = now; doHeartbeat(); }
  // 4) Pendientes
  if (quiet) trySync();
  // 5) Pantalla en reposo
  if ((int32_t)(now - holdUntil) >= 0) idleScreen();
}
