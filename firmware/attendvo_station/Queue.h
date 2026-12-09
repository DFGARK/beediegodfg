// Cola offline persistente en LittleFS (sobrevive a reinicios y cortes de energia).
// Una linea por evento: eventId,uid,epoch,calidadHora,intentos
#pragma once
#include <Arduino.h>

struct QEvent { String eventId, uid, quality; uint32_t epoch = 0; uint16_t attempts = 0; };

namespace Queue {
  bool begin();
  uint32_t count();
  bool push(const QEvent& e);                   // false si no se pudo guardar (memoria llena o error)
  int  peek(QEvent* out, int max);              // lee los primeros eventos sin quitarlos
  bool drop(int n, bool bumpNextAttempts);      // quita los n primeros; opcionalmente suma un intento al siguiente
  void incident(const String& line);            // registro controlado de eventos rechazados definitivamente
  uint32_t incidentCount();
}
