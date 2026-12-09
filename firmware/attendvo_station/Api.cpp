#include "Api.h"
#include "config.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <time.h>

static WiFiClientSecure tls;
static HTTPClient http;
static bool tlsReady = false, timeStarted = false, ntpOk = false;
static const uint16_t HTTP_TIMEOUT_MS = 4000;

static void prepareTls() {
  if (tlsReady) return;
#if TLS_INSECURE_TEST
  tls.setInsecure();                     // SOLO banco de pruebas
  Serial.println("[TLS] ATENCION: validacion de certificado DESACTIVADA");
#else
  tls.setCACert(ROOT_CA);                // validacion real del servidor
#endif
  tlsReady = true;
}

bool Api::connectWifi(uint32_t timeoutMs) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < timeoutMs) delay(100);
  return WiFi.status() == WL_CONNECTED;
}
void Api::keepWifi() {
  static uint32_t last = 0;
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - last < 10000) return;
  last = millis();
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}
bool Api::wifiUp() { return WiFi.status() == WL_CONNECTED; }
int Api::rssi() { return WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : -127; }

void Api::startTime() {
  if (!timeStarted) { configTime(GMT_OFFSET_SEC, 0, "pool.ntp.org", "time.google.com"); timeStarted = true; }
}
bool Api::timeReliable() {
  if (!ntpOk && time(nullptr) > 1700000000) ntpOk = true;   // sin NTP el reloj arranca en 1970
  return ntpOk;
}
uint32_t Api::epoch() { return (uint32_t)time(nullptr); }

const char* Api::kindName(Kind k) {
  switch (k) { case R_OK: return "ok"; case R_AUTH: return "auth"; case R_SERVER: return "servidor"; case R_NO_WIFI: return "sin_wifi";
    case R_DNS: return "dns"; case R_TLS: return "tls"; case R_TIMEOUT: return "timeout"; default: return "servidor_caido"; }
}

static String url(const String& path) { return String("https://") + API_HOST + ":" + API_PORT + API_BASE_PATH + path; }

// Un error de transporte (codigo negativo de HTTPClient) se clasifica por causa.
static Api::Kind transportKind(int code) {
  if (!Api::wifiUp()) return Api::R_NO_WIFI;
  if (code == HTTPC_ERROR_READ_TIMEOUT) return Api::R_TIMEOUT;
  char buf[100]; int tlsErr = tls.lastError(buf, sizeof(buf));
  if (tlsErr != 0) { Serial.printf("[TLS] error %d: %s\n", tlsErr, buf); return Api::R_TLS; }
  IPAddress ip;
  if (!WiFi.hostByName(API_HOST, ip)) return Api::R_DNS;
  return Api::R_DOWN;
}

static int post(const String& path, const String& body, String& payload) {
  prepareTls();
  http.setReuse(true);
  http.setTimeout(HTTP_TIMEOUT_MS);
  if (!http.begin(tls, url(path))) return -1;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-api-key", STATION_KEY);
  http.addHeader("x-reader-id", STATION_ID);
  int code = http.POST(body);
  if (code > 0) payload = http.getString();
  http.end();
  return code;
}

Api::Result Api::scan(const QEvent& ev, bool offline) {
  Result r;
  uint32_t t0 = millis();
  if (!wifiUp()) { r.kind = R_NO_WIFI; return r; }

  JsonDocument d;
  d["rfidUid"] = ev.uid;
  d["readerId"] = STATION_ID;
  d["eventId"] = ev.eventId;
  if (ev.epoch > 0) d["eventTime"] = ev.epoch;
  d["timeQuality"] = ev.quality;
  d["offline"] = offline;
  String body; serializeJson(d, body);

  String payload;
  int code = post("/attendance/register", body, payload);
  r.ms = millis() - t0; r.http = code;
  if (code <= 0) { r.kind = transportKind(code); return r; }

  JsonDocument filter; filter["result"] = true; filter["code"] = true; filter["studentName"] = true; filter["retryable"] = true; filter["uid"] = true;
  JsonDocument doc;
  if (deserializeJson(doc, payload, DeserializationOption::Filter(filter))) { r.kind = (code >= 500) ? R_SERVER : R_DOWN; r.retryable = true; return r; }
  r.result = doc["result"] | ""; r.code = doc["code"] | ""; r.name = doc["studentName"] | ""; r.uid = doc["uid"] | "";
  r.retryable = doc["retryable"] | (code >= 500 || code == 429);

  if (code == 401 || r.result == "auth_error" || r.code == "READER_DISABLED" || r.code == "READER_UNREGISTERED") { r.kind = R_AUTH; return r; }
  if (code == 429 || code >= 500 || r.retryable) { r.kind = R_SERVER; return r; }
  r.kind = r.result.length() ? R_OK : R_DOWN;     // 2xx/4xx con resultado de negocio claro
  return r;
}

bool Api::heartbeat(Linking& link, uint32_t pending, bool synced, const String& lastError, uint32_t latencyMs) {
  if (!wifiUp()) return false;
  JsonDocument d;
  d["firmwareVersion"] = FIRMWARE_VERSION;
  d["wifiRssi"] = rssi();
  d["pendingEvents"] = pending;
  d["latencyMs"] = latencyMs;
  if (synced) d["synced"] = true;
  if (lastError.length()) d["lastError"] = lastError;
  d["ipAddress"] = WiFi.localIP().toString();
  String body; serializeJson(d, body);
  String payload;
  int code = post(String("/readers/") + STATION_ID + "/heartbeat", body, payload);
  if (code != 200) return false;
  JsonDocument filter; filter["linking"] = true;
  JsonDocument doc;
  if (deserializeJson(doc, payload, DeserializationOption::Filter(filter))) return false;
  JsonObject l = doc["linking"];
  link = Linking();
  if (!l.isNull()) {
    link.present = true; link.sessionId = l["sessionId"] | ""; link.state = l["state"] | ""; link.mode = l["mode"] | "";
    link.uid = l["uid"] | ""; link.name = l["name"] | "";
  }
  return true;
}
