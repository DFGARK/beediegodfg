// Lector PN532 por SPI de hardware (Adafruit PN532) con validacion, reintentos y recuperacion.
#pragma once
#include <Arduino.h>

namespace Rfid {
  enum State { NOT_STARTED, READY, NOT_FOUND, SAM_ERROR };
  State begin();                         // inicializa; reintenta un numero limitado de veces
  State state();
  uint32_t firmware();                   // 0x32010607 -> chip 0x32, firmware 1.6
  // Lee una tarjeta si hay una presente. Devuelve el UID normalizado (HEX mayusculas) o "".
  String poll(uint16_t timeoutMs = 50);
  // Comprueba que el chip siga respondiendo; si no, intenta reiniciarlo (max 3 intentos).
  bool healthCheck();
  uint32_t errorCount();
}
