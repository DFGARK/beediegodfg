// Buzzer activo con patrones no bloqueantes (millis). Un buzzer activo solo tiene un tono:
// los patrones se diferencian por numero y duracion de pitidos.
#pragma once
#include <Arduino.h>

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
