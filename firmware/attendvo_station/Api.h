// WiFi, hora (NTP) y comunicacion HTTPS con la API de ATTENDVO.
#pragma once
#include <Arduino.h>
#include "Queue.h"

namespace Api {
  // Por que fallo (o no) una solicitud: NO se trata cualquier error como "sin conexion".
  enum Kind { R_OK, R_AUTH, R_SERVER, R_NO_WIFI, R_DNS, R_TLS, R_TIMEOUT, R_DOWN };

  struct Result {
    Kind kind = R_DOWN;
    int http = 0;
    String result, code, name, uid;
    bool retryable = false;
    uint32_t ms = 0;
  };
  struct Linking { bool present = false; String sessionId, state, mode, uid, name; };

  bool connectWifi(uint32_t timeoutMs);   // bloqueante solo en el arranque
  void keepWifi();                        // reconexion no bloqueante
  bool wifiUp();
  int  rssi();
  void startTime();                       // NTP (Guatemala UTC-6)
  bool timeReliable();                    // true si NTP ya sincronizo
  uint32_t epoch();

  Result scan(const QEvent& ev, bool offline);
  bool heartbeat(Linking& link, uint32_t pending, bool synced, const String& lastError, uint32_t latencyMs);
  const char* kindName(Kind k);
}
