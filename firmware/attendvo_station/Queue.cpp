#include "Queue.h"
#include <LittleFS.h>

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

bool Queue::begin() {
  if (!LittleFS.begin(true)) { Serial.println("[COLA] LittleFS no inicio"); return false; }   // true = formatea solo si esta vacio/danado
  n = 0;
  File f = LittleFS.open(QF, "r");
  if (f) { while (f.available()) { String l = f.readStringUntil('\n'); l.trim(); if (l.length()) n++; } f.close(); }
  File g = LittleFS.open(IF_, "r");
  if (g) { while (g.available()) { g.readStringUntil('\n'); inc++; } g.close(); }
  Serial.printf("[COLA] pendientes: %u, incidencias: %u\n", n, inc);
  return true;
}
uint32_t Queue::count() { return n; }
uint32_t Queue::incidentCount() { return inc; }

bool Queue::push(const QEvent& e) {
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

int Queue::peek(QEvent* out, int max) {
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

bool Queue::drop(int drop_n, bool bump) {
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

void Queue::incident(const String& line) {
  File f = LittleFS.open(IF_, "a");
  if (!f) return;
  if (f.size() < MAX_INCIDENT_BYTES) { f.println(line); inc++; }
  f.close();
}
